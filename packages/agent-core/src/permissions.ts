import { createMatcher, isInside, normalizePath } from '@bh/fs';
import type { PolicyRule } from '@bh/model-client';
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

interface SessionGrant {
  tool: string;
  scope?: string; // Ordner
}

export class PermissionManager {
  private grants: SessionGrant[] = [];
  private matchers: { rule: PolicyRule; match: (p: string) => boolean }[] = [];

  constructor(
    public mode: PermissionMode = 'ask',
    policies: PolicyRule[] = [],
  ) {
    this.setPolicies(policies);
  }

  setPolicies(policies: PolicyRule[]): void {
    this.matchers = policies.map((rule) => ({ rule, match: createMatcher(rule.pattern) }));
  }

  grant(tool: string, scope?: string): void {
    this.grants.push({ tool, scope: scope !== undefined ? normalizePath(scope) : undefined });
  }

  clearGrants(): void {
    this.grants = [];
  }

  /** Ist das Werkzeug in diesem Modus überhaupt verfügbar? */
  toolAvailable(kind: ToolKind, readOnlyCapable = false): boolean {
    if (kind === 'read' || kind === 'meta') return true;
    if (this.mode === 'plan' || this.mode === 'readonly') return readOnlyCapable;
    return true;
  }

  check(toolName: string, kind: ToolKind, paths: string[], readOnlyCapable = false): PermissionCheck {
    // 1. Richtlinien (stärkste zuerst: deny > ask > allow)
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

    if (kind === 'read' || kind === 'meta') return policyAsk ? { action: 'ask', reason: policyAsk } : { action: 'allow' };

    // 2. Modus
    if (this.mode === 'plan' || this.mode === 'readonly') {
      if (readOnlyCapable) return { action: 'allow' };
      return {
        action: 'deny',
        reason: this.mode === 'plan' ? 'Im Planmodus sind keine Änderungen erlaubt. Lege zuerst den Plan mit ExitPlanMode vor.' : 'Der Nur-Lese-Modus ist aktiv.',
      };
    }
    if (policyAsk) return { action: 'ask', reason: policyAsk };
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
