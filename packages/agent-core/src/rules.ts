import { createMatcher, dirname, normalizePath } from '@bh/fs';
import type { PermissionRuleSet } from '@bh/model-client';

/**
 * Berechtigungsregeln im Stil von Claude Code:
 *   "Read"                 – Werkzeug ohne Einschränkung
 *   "Write(Berichte/**)"   – Pfadmuster (Glob)
 *   "Shell(ls *)"          – Befehl (Glob auf den Befehlstext; "npm run *" = Präfix)
 *   "WebFetch(domain:example.com)"
 *   "mcp__crm__*"          – Platzhalter im Werkzeugnamen
 */
export interface ParsedRule {
  raw: string;
  tool: (name: string) => boolean;
  pattern?: string;
  match?: (target: string) => boolean;
}

function globToRegex(glob: string): RegExp {
  const esc = glob.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\?/g, '.');
  return new RegExp(`^${esc}$`, 'is');
}

export function parseRule(raw: string): ParsedRule | null {
  const m = /^\s*([A-Za-z0-9_*:-]+)\s*(?:\(([\s\S]*)\))?\s*$/.exec(raw);
  if (!m) return null;
  const toolRe = globToRegex(m[1]!);
  const pattern = m[2]?.trim();
  const rule: ParsedRule = { raw, tool: (n) => toolRe.test(n) };
  if (pattern) {
    rule.pattern = pattern;
    if (pattern.startsWith('domain:')) {
      const d = pattern.slice(7).toLowerCase();
      rule.match = (t) => t.startsWith('domain:') && (t.slice(7) === d || t.slice(7).endsWith('.' + d));
    } else if (/[/*]/.test(pattern) && !/\s/.test(pattern)) {
      // Pfad-Glob; zusätzlich für Befehle als Textmuster
      const pm = createMatcher(pattern.replace(/^\.\//, ''));
      const tm = globToRegex(pattern);
      rule.match = (t) => (t.startsWith('cmd:') ? tm.test(t.slice(4)) : pm(normalizePath(t)) || tm.test(t));
    } else {
      // Befehlsmuster, z. B. "ls *" oder "python3 auswertung.py"
      const tm = globToRegex(pattern);
      rule.match = (t) => (t.startsWith('cmd:') ? tm.test(t.slice(4).trim()) : tm.test(t));
    }
  }
  return rule;
}

export interface CompiledRules {
  allow: ParsedRule[];
  ask: ParsedRule[];
  deny: ParsedRule[];
}

export function compileRules(...sets: (PermissionRuleSet | undefined)[]): CompiledRules {
  const out: CompiledRules = { allow: [], ask: [], deny: [] };
  for (const s of sets) {
    if (!s) continue;
    for (const k of ['allow', 'ask', 'deny'] as const) for (const r of s[k] ?? []) {
      const p = parseRule(r);
      if (p) out[k].push(p);
    }
  }
  return out;
}

/** Trifft eine Regel auf den Aufruf zu? Ohne Muster: jeder Aufruf des Werkzeugs. Mit Muster: alle Ziele müssen passen. */
export function ruleMatches(rule: ParsedRule, toolName: string, targets: string[]): boolean {
  if (!rule.tool(toolName)) return false;
  if (!rule.match) return true;
  if (!targets.length) return false;
  return targets.every((t) => rule.match!(t));
}

/** deny-Regeln: ein einziges passendes Ziel reicht */
export function denyMatches(rule: ParsedRule, toolName: string, targets: string[]): boolean {
  if (!rule.tool(toolName)) return false;
  if (!rule.match) return true;
  return targets.some((t) => rule.match!(t));
}

/** Vorschlag für „Immer erlauben“ — so eng wie sinnvoll. */
export function suggestRule(toolName: string, targets: string[]): string {
  const cmd = targets.find((t) => t.startsWith('cmd:'));
  if (cmd) {
    const first = cmd.slice(4).trim().split(/\s+/)[0];
    return first ? `${toolName}(${first} *)` : toolName;
  }
  const dom = targets.find((t) => t.startsWith('domain:'));
  if (dom) return `${toolName}(${dom})`;
  const paths = targets.filter((t) => !t.includes(':'));
  if (paths.length) {
    const dirs = [...new Set(paths.map((p) => dirname(p)))];
    if (dirs.length === 1) return `${toolName}(${dirs[0] ? `${dirs[0]}/**` : '**'})`;
  }
  return toolName;
}
