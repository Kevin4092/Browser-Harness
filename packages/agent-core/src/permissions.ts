import { createMatcher, createProtectMatcher, type FsOp, isInside, normalizePath } from '@bh/fs';
import type { PermissionRuleSet, PolicyRule } from '@bh/model-client';
import { type CompiledRules, compileRules, findAllow, findRestriction, type ParsedRule } from './rules.js';
import type { ToolKind } from './tool.js';

/**
 * plan     — nur lesen, Agent erarbeitet einen Plan und legt ihn zur Freigabe vor
 * readonly — nur lesen
 * ask      — vor jeder Änderung fragen
 * auto     — Änderungen automatisch, Löschen/Überschreiben von Binärdateien fragen
 */
export type PermissionMode = 'plan' | 'readonly' | 'ask' | 'auto';

export const MODE_LABELS: Record<PermissionMode, string> = {
  plan: 'Planen',
  readonly: 'Nur lesen',
  ask: 'Vor Änderungen fragen',
  auto: 'Änderungen automatisch',
};

/** `explicit`: durch eine Regel oder Freigabe erlaubt, nicht nur mangels Verbot */
export type PermissionCheck = { action: 'allow'; explicit?: boolean } | { action: 'ask'; reason?: string } | { action: 'deny'; reason: string };

export type RuleScope = 'company' | 'user' | 'workspace' | 'session';

interface SessionGrant {
  tool: string;
  scope?: string; // Ordner
}

/** Welche Werkzeugnamen in Pfadregeln für welche Art von Zugriff stehen */
const OP_TOOLS: Record<FsOp, string[]> = { read: ['Read'], write: ['Write', 'Edit'], destructive: ['Delete'] };

/**
 * Einstellungen, die der Agent selbst befolgt (Regeln, Hooks, Befehle, Skills). Er darf sie nur
 * mit Zustimmung des Nutzers ändern – sonst könnte er sich seine Verbote selbst streichen.
 */
export function isConfigPath(path: string): boolean {
  const parts = normalizePath(path).normalize('NFC').toLowerCase().split('/');
  const i = parts.findIndex((p) => p === '.harness' || p === '.claude');
  if (i < 0) return false;
  // Arbeitsstände von Recherche und Stapel schreibt der Agent laufend
  return !(parts[i] === '.harness' && (parts[i + 1] === 'recherche' || parts[i + 1] === 'stapel'));
}

export class PermissionManager {
  private grants: SessionGrant[] = [];
  private matchers: { rule: PolicyRule; match: (p: string) => boolean }[] = [];
  /** Namen der eingebundenen Ordner, falls Pfade damit beginnen */
  roots: () => string[] = () => [];
  private ruleSets: Record<RuleScope, PermissionRuleSet> = { company: {}, user: {}, workspace: {}, session: {} };
  private compiled: CompiledRules = { allow: [], ask: [], deny: [] };
  private companyCompiled: CompiledRules = { allow: [], ask: [], deny: [] };

  constructor(
    public mode: PermissionMode = 'ask',
    policies: PolicyRule[] = [],
  ) {
    this.setPolicies(policies);
  }

  setPolicies(policies: PolicyRule[]): void {
    this.matchers = policies.map((rule) => ({ rule, match: rule.action === 'allow' ? createMatcher(rule.pattern) : createProtectMatcher(rule.pattern) }));
  }

  /** Regeln einer Ebene setzen (Firma, Nutzer, Ordner, Sitzung) */
  setRules(scope: RuleScope, rules: PermissionRuleSet | undefined): void {
    this.ruleSets[scope] = rules ?? {};
    this.recompile();
  }

  getRules(scope: RuleScope): PermissionRuleSet {
    return this.ruleSets[scope];
  }

  addRule(scope: RuleScope, kind: 'allow' | 'ask' | 'deny', rule: string): void {
    const set = { ...this.ruleSets[scope] };
    set[kind] = [...new Set([...(set[kind] ?? []), rule])];
    this.setRules(scope, set);
  }

  private recompile(): void {
    const { company, user, workspace, session } = this.ruleSets;
    this.compiled = compileRules(company, user, workspace, session);
    this.companyCompiled = compileRules(company);
  }

  /** Übernimmt Richtlinien, Regeln und Freigaben eines anderen Managers (für Unteragenten) */
  inheritFrom(other: PermissionManager): void {
    this.matchers = other.matchers;
    this.grants = other.grants;
    this.ruleSets = other.ruleSets;
    this.roots = other.roots;
    this.recompile();
  }

  grant(tool: string, scope?: string): void {
    this.grants.push({ tool, scope: scope !== undefined ? normalizePath(scope) : undefined });
  }

  clearGrants(): void {
    this.grants = [];
    this.setRules('session', {});
  }

  /** Ist das Werkzeug in diesem Modus überhaupt verfügbar? */
  toolAvailable(kind: ToolKind, readOnlyCapable = false): boolean {
    if (kind === 'read' || kind === 'meta') return true;
    if (this.mode === 'plan' || this.mode === 'readonly') return readOnlyCapable;
    return true;
  }

  /** Schreibweisen eines Pfads: mit und ohne Ordnernamen davor, und wo eine Datei lag, bevor sie in den Papierkorb kam */
  private variants(path: string): string[] {
    const p = normalizePath(path);
    const out = [p];
    const cut = p.indexOf('/');
    if (cut > 0 && this.roots().includes(p.slice(0, cut))) out.push(p.slice(cut + 1));
    for (const v of [...out]) {
      const m = /^(?:[^/]+\/)?\.papierkorb\/[^/]+\/(.+)$/.exec(v);
      if (m) out.push(m[1]!);
    }
    return out;
  }

  /** Gibt es Regeln, die das Lesen einzelner Pfade einschränken? */
  get protectsReading(): boolean {
    const limits = (r: ParsedRule) => !!r.protects && r.tool('Read');
    return this.matchers.some(({ rule }) => rule.action !== 'allow' && (!rule.kinds?.length || rule.kinds.includes('read'))) || this.compiled.deny.some(limits) || this.compiled.ask.some(limits);
  }

  /**
   * Darf ein Werkzeug diesen Pfad anfassen? Gilt für jeden einzelnen Zugriff, auch wenn das
   * Werkzeug den Pfad nicht vorher nennt (Suche, Shell, Python, ganze Ordner).
   */
  pathAccess(path: string, op: FsOp): PermissionCheck {
    const variants = this.variants(path);
    let ask: string | undefined;
    for (const { rule, match } of this.matchers) {
      if (rule.action === 'allow' || (rule.kinds?.length && !rule.kinds.includes(op)) || !variants.some(match)) continue;
      if (rule.action === 'deny') return { action: 'deny', reason: rule.reason ?? `Richtlinie verbietet den Zugriff auf ${path}` };
      ask ??= rule.reason ?? `Richtlinie verlangt Rückfrage für ${path}`;
    }
    const hits = (r: ParsedRule) => !!r.protects && OP_TOOLS[op].some((t) => r.tool(t)) && variants.some(r.protects);
    const deny = this.compiled.deny.find(hits);
    if (deny) return { action: 'deny', reason: `Regel "${deny.raw}" verbietet den Zugriff auf ${path}.` };
    if (ask) return { action: 'ask', reason: ask };
    const rule = this.companyCompiled.ask.find(hits) ?? this.compiled.ask.find((r) => hits(r) && !OP_TOOLS[op].some((t) => findAllow(this.compiled.allow, t, [variants[0]!])));
    return rule ? { action: 'ask', reason: `Regel "${rule.raw}" verlangt eine Rückfrage für ${path}.` } : { action: 'allow' };
  }

  /**
   * @param paths   berührte Pfade (für Richtlinien und Pfadregeln)
   * @param targets zusätzliche Regelziele, z. B. "cmd:ls -la" oder "domain:example.com"
   */
  check(toolName: string, kind: ToolKind, paths: string[], readOnlyCapable = false, targets: string[] = []): PermissionCheck {
    const all = [...paths.map((p) => normalizePath(p)), ...targets];
    const protectedTargets = [...paths.flatMap((p) => this.variants(p)), ...targets];

    // 1. Pfad-Richtlinien der Firma (deny > ask > allow)
    let policyAsk: string | undefined;
    let policyAllow = paths.length > 0;
    for (const p of paths) {
      let matchedAllow = false;
      for (const { rule, match } of this.matchers) {
        if (rule.kinds?.length && kind !== 'meta' && !rule.kinds.includes(kind as 'read' | 'write' | 'destructive')) continue;
        if (!(rule.action === 'allow' ? match(normalizePath(p)) : this.variants(p).some(match))) continue;
        if (rule.action === 'deny') return { action: 'deny', reason: rule.reason ?? `Richtlinie verbietet den Zugriff auf ${p}` };
        if (rule.action === 'ask') policyAsk = rule.reason ?? `Richtlinie verlangt Rückfrage für ${p}`;
        if (rule.action === 'allow') matchedAllow = true;
      }
      if (!matchedAllow) policyAllow = false;
    }

    // 2. Verbotsregeln aller Ebenen
    const deny = findRestriction(this.compiled.deny, toolName, protectedTargets);
    if (deny && !deny.unsure) return { action: 'deny', reason: `Regel "${deny.rule.raw}" verbietet diesen Aufruf.` };

    // 3. Modus: Nur lesen / Planen
    const changing = kind === 'write' || kind === 'destructive';
    if (changing && (this.mode === 'plan' || this.mode === 'readonly')) {
      if (readOnlyCapable) return { action: 'allow' };
      return {
        action: 'deny',
        reason: this.mode === 'plan' ? 'Im Planmodus sind keine Änderungen erlaubt. Lege zuerst den Plan mit ExitPlanMode vor.' : 'Der Nur-Lese-Modus ist aktiv.',
      };
    }

    // 4. Rückfrage-Regeln (Firmenregeln haben Vorrang vor Erlaubnisregeln)
    const companyAsk = findRestriction(this.companyCompiled.ask, toolName, protectedTargets);
    if (companyAsk) return { action: 'ask', reason: `Firmenregel "${companyAsk.rule.raw}" verlangt eine Rückfrage.` };
    if (policyAsk) return { action: 'ask', reason: policyAsk };
    if (deny) return { action: 'ask', reason: `Der Befehl lässt sich nicht sicher beurteilen, und die Regel "${deny.rule.raw}" verbietet einen Teil der Befehle.` };
    const ask = findRestriction(this.compiled.ask, toolName, protectedTargets);

    // 5. Erlaubnisregeln
    if (findAllow(this.compiled.allow, toolName, all)) return { action: 'allow', explicit: true };
    if (ask) return { action: 'ask', reason: `Regel "${ask.rule.raw}" verlangt eine Rückfrage.` };

    if (this.isGranted(toolName, paths)) return { action: 'allow', explicit: true };
    if (kind === 'read' || kind === 'meta') return { action: 'allow' };
    if (policyAllow) return { action: 'allow' };
    if (kind === 'destructive') return { action: 'ask' };
    if (this.mode === 'auto') return { action: 'allow' };
    return { action: 'ask' };
  }

  private isGranted(toolName: string, paths: string[]): boolean {
    return this.grants.some(
      (g) => g.tool === toolName && (g.scope === undefined || (paths.length > 0 && paths.every((p) => isInside(p, g.scope!)))),
    );
  }
}
