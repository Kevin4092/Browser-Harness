import { createMatcher, createProtectMatcher, dirname, normalizePath } from '@bh/fs';
import type { PermissionRuleSet } from '@bh/model-client';
import { commandAllowed, commandFragments, suggestCommand } from './shell-rules.js';

/**
 * Berechtigungsregeln im Stil von Claude Code:
 *   "Read"                 – Werkzeug ohne Einschränkung
 *   "Write(Berichte/**)"   – Pfadmuster (Glob)
 *   "Shell(ls *)"          – Befehl (Glob auf den Befehlstext; "npm run *" = Präfix); bei
 *                            zusammengesetzten Befehlen muss jeder Teil erlaubt sein
 *   "WebFetch(domain:example.com)"
 *   "mcp__crm__*"          – Platzhalter im Werkzeugnamen
 */
export interface ParsedRule {
  raw: string;
  tool: (name: string) => boolean;
  pattern?: string;
  match?: (target: string) => boolean;
  /** Großzügiger Vergleich eines Pfads für Verbote und Rückfragen: auch Verstecktes und alles unterhalb */
  protects?: (path: string) => boolean;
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
    const text = globToRegex(pattern);
    // "ls *" meint auch "ls" ohne Angaben
    const command = pattern.endsWith(' *') ? [text, globToRegex(pattern.slice(0, -2))] : [text];
    if (pattern.startsWith('domain:')) {
      const d = pattern.slice(7).toLowerCase();
      rule.match = (t) => t.startsWith('domain:') && (t.slice(7) === d || t.slice(7).endsWith('.' + d));
    } else {
      const path = /[/*]/.test(pattern) && !/\s/.test(pattern) ? createMatcher(pattern.replace(/^\.\//, '')) : null;
      rule.match = (t) => (t.startsWith('cmd:') ? command.some((re) => re.test(t.slice(4).trim())) : !!path?.(normalizePath(t)) || text.test(t));
      rule.protects = createProtectMatcher(pattern);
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

/** Erlaubnis: Ohne Muster gilt sie für jeden Aufruf des Werkzeugs, mit Muster müssen alle Ziele passen. */
export function findAllow(rules: ParsedRule[], toolName: string, targets: string[]): ParsedRule | undefined {
  const own = rules.filter((r) => r.tool(toolName));
  const free = own.find((r) => !r.match || r.pattern === '*');
  if (free) return free;
  if (!targets.length) return undefined;
  const cmd = targets.find((t) => t.startsWith('cmd:'));
  if (cmd) {
    const text = cmd.slice(4).trim();
    // Genau dieser Befehl wurde erlaubt, auch wenn er zusammengesetzt ist
    const exact = own.find((r) => r.pattern === text);
    if (exact) return exact;
    let hit: ParsedRule | undefined;
    const ok = commandAllowed(text, (part) => {
      const r = own.find((x) => x.match!(`cmd:${part}`));
      hit ??= r;
      return !!r;
    });
    return ok ? hit : undefined;
  }
  return own.find((r) => targets.every((t) => r.match!(t)));
}

/** Verbot oder Rückfrage: Ein einziges passendes Ziel reicht. `unsure`, wenn ein Befehl etwas Unerkennbares ausführt. */
export function findRestriction(rules: ParsedRule[], toolName: string, targets: string[]): { rule: ParsedRule; unsure?: boolean } | undefined {
  let unsure: ParsedRule | undefined;
  for (const r of rules) {
    if (!r.tool(toolName)) continue;
    if (!r.match) return { rule: r };
    for (const t of targets) {
      if (r.match(t) || (!/^(?:cmd|domain):/.test(t) && r.protects?.(t))) return { rule: r };
      if (!t.startsWith('cmd:') || !r.protects) continue;
      const f = commandFragments(t.slice(4));
      if (f.commands.some((c) => r.match!(`cmd:${c}`))) return { rule: r };
      if (f.opaque) unsure ??= r;
    }
  }
  return unsure && { rule: unsure, unsure: true };
}

/** Vorschlag für „Immer erlauben“ — so eng wie sinnvoll. */
export function suggestRule(toolName: string, targets: string[]): string | undefined {
  const cmd = targets.find((t) => t.startsWith('cmd:'));
  if (cmd) {
    const command = suggestCommand(cmd.slice(4));
    // Leere Befehle und Zeilen, die sich nicht als Regel schreiben lassen, bekommen keinen Vorschlag
    return command && parseRule(`${toolName}(${command})`)?.pattern === command ? `${toolName}(${command})` : undefined;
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
