import { createMatcher, isInside, normalizePath } from '@bh/fs';
import type { PermissionRuleSet, PolicyRule } from '@bh/model-client';
import { type CompiledRules, compileRules, denyMatches, ruleMatches } from './rules.js';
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

export type PermissionCheck = { action: 'allow' } | { action: 'ask'; reason?: string } | { action: 'deny'; reason: string };

export type RuleScope = 'company' | 'user' | 'workspace' | 'session';

interface SessionGrant {
  tool: string;
  scope?: string; // Ordner
}

export class PermissionManager {
  private grants: SessionGrant[] = [];
  private matchers: { rule: PolicyRule; match: (p: string) => boolean }[] = [];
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
    this.matchers = policies.map((rule) => ({ rule, match: createMatcher(rule.pattern) }));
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

  /**
   * @param paths   berührte Pfade (für Richtlinien und Pfadregeln)
   * @param targets zusätzliche Regelziele, z. B. "cmd:ls -la" oder "domain:example.com"
   */
  check(toolName: string, kind: ToolKind, paths: string[], readOnlyCapable = false, targets: string[] = []): PermissionCheck {
    const all = [...paths.map((p) => normalizePath(p)), ...targets];

    // 1. Pfad-Richtlinien der Firma (deny > ask > allow)
    let policyAsk: string | undefined;
    let policyAllow = paths.length > 0;
    for (const p of paths) {
      let matchedAllow = false;
      for (const { rule, match } of this.matchers) {
        if (rule.kinds?.length && kind !== 'meta' && !rule.kinds.includes(kind as 'read' | 'write' | 'destructive')) continue;
        if (!match(normalizePath(p))) continue;
        if (rule.action === 'deny') return { action: 'deny', reason: rule.reason ?? `Richtlinie verbietet den Zugriff auf ${p}` };
        if (rule.action === 'ask') policyAsk = rule.reason ?? `Richtlinie verlangt Rückfrage für ${p}`;
        if (rule.action === 'allow') matchedAllow = true;
      }
      if (!matchedAllow) policyAllow = false;
    }

    // 2. Verbotsregeln aller Ebenen
    const deny = this.compiled.deny.find((r) => denyMatches(r, toolName, all));
    if (deny) return { action: 'deny', reason: `Regel "${deny.raw}" verbietet diesen Aufruf.` };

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
    const companyAsk = this.companyCompiled.ask.find((r) => ruleMatches(r, toolName, all) || denyMatches(r, toolName, all));
    if (companyAsk) return { action: 'ask', reason: `Firmenregel "${companyAsk.raw}" verlangt eine Rückfrage.` };
    if (policyAsk) return { action: 'ask', reason: policyAsk };
    const askRule = this.compiled.ask.find((r) => ruleMatches(r, toolName, all));

    // 5. Erlaubnisregeln
    const allowRule = this.compiled.allow.find((r) => ruleMatches(r, toolName, all));
    if (askRule && !allowRule) return { action: 'ask', reason: `Regel "${askRule.raw}" verlangt eine Rückfrage.` };
    if (allowRule) return { action: 'allow' };

    if (kind === 'read' || kind === 'meta') return { action: 'allow' };
    if (this.isGranted(toolName, paths)) return { action: 'allow' };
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
