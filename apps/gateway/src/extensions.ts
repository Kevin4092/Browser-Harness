/**
 * Erweiterungen (entsprechen den Plugins von Claude Code): Ordner je Erweiterung unter `extensionsDir`.
 *
 *   <erw>/erweiterung.json      { name, description, departments?: string[] }   (leer/fehlend = alle Abteilungen)
 *   <erw>/befehle/*.md          Frontmatter: description, argument-hint, model, allowed-tools; Rest = Vorlage
 *   <erw>/agenten/*.md          Frontmatter: name, description, tools (Komma-Liste), model; Rest = Systemprompt
 *   <erw>/stile/*.md            Frontmatter: name, description; Rest = Stilanweisung
 *   <erw>/skills/<name>/SKILL.md
 *   <erw>/hooks.json            HookDef[]
 *   <erw>/rechte.json           PermissionRuleSet
 */
import fs from 'node:fs';
import path from 'node:path';
import type { AgentDef, CommandDef, HookDef, HookEvent, OutputStyleDef, PermissionRuleSet } from '@bh/model-client';
import { parseFrontmatter } from './skills.js';

const NAME_RE = /^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u;
const EVENTS: HookEvent[] = ['PreToolUse', 'PostToolUse', 'UserPromptSubmit', 'Stop', 'SessionStart'];

export interface ExtAssistant {
  id: string;
  name: string;
  description: string;
  icon?: string;
  systemPrompt: string;
  /** Sammlungs-IDs oder -Namen; werden pro Nutzer aufgelöst */
  knowledge: string[];
  tools?: string[];
  starters?: string[];
  outputStyle?: string;
}

export interface Extension {
  name: string;
  description: string;
  /** Leer = gilt für alle Abteilungen */
  departments: string[];
  commands: CommandDef[];
  agents: AgentDef[];
  styles: OutputStyleDef[];
  assistants: ExtAssistant[];
  skillsDir: string;
  hooks: HookDef[];
  permissions: PermissionRuleSet;
}

const list = (v: string | undefined): string[] | undefined => (v ? v.split(',').map((s) => s.trim()).filter(Boolean) : undefined);

function readJson(file: string): unknown {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return undefined;
  }
}

function mdFiles(dir: string): { name: string; text: string }[] {
  try {
    return fs
      .readdirSync(dir, { withFileTypes: true })
      .filter((e) => e.isFile() && e.name.endsWith('.md') && NAME_RE.test(e.name.slice(0, -3)))
      .sort((a, b) => a.name.localeCompare(b.name))
      .map((e) => ({ name: e.name.slice(0, -3), text: fs.readFileSync(path.join(dir, e.name), 'utf8') }));
  } catch {
    return [];
  }
}

export function validateHooks(v: unknown, source?: string): HookDef[] {
  if (!Array.isArray(v)) return [];
  const out: HookDef[] = [];
  for (const h of v) {
    if (!h || !EVENTS.includes(h.event) || !['shell', 'python'].includes(h.language) || typeof h.script !== 'string' || !h.script.trim()) continue;
    out.push({
      event: h.event,
      ...(typeof h.matcher === 'string' && h.matcher ? { matcher: h.matcher } : {}),
      language: h.language,
      script: h.script,
      ...(typeof h.timeoutSeconds === 'number' ? { timeoutSeconds: h.timeoutSeconds } : {}),
      source: typeof h.source === 'string' ? h.source : source,
    });
  }
  return out;
}

export function validatePermissions(v: unknown): PermissionRuleSet {
  const o = (v && typeof v === 'object' ? v : {}) as Record<string, unknown>;
  const arr = (x: unknown) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && s.trim() !== '') : undefined);
  const out: PermissionRuleSet = {};
  for (const k of ['allow', 'ask', 'deny'] as const) {
    const a = arr(o[k]);
    if (a?.length) out[k] = a;
  }
  return out;
}

export function mergePermissions(...sets: PermissionRuleSet[]): PermissionRuleSet {
  const out: PermissionRuleSet = {};
  for (const k of ['allow', 'ask', 'deny'] as const) {
    const all = [...new Set(sets.flatMap((s) => s[k] ?? []))];
    if (all.length) out[k] = all;
  }
  return out;
}

/** Liest alle Erweiterungen (bei jeder Anfrage neu, die Ordner sind klein). */
export function loadExtensions(dir: string): Extension[] {
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return [];
  }
  const out: Extension[] = [];
  for (const e of entries.filter((x) => x.isDirectory() && !x.name.startsWith('.')).sort((a, b) => a.name.localeCompare(b.name))) {
    const root = path.join(dir, e.name);
    const meta = (readJson(path.join(root, 'erweiterung.json')) ?? {}) as { name?: string; description?: string; departments?: unknown };
    const name = typeof meta.name === 'string' && meta.name ? meta.name : e.name;
    const departments = Array.isArray(meta.departments) ? meta.departments.filter((d): d is string => typeof d === 'string' && d !== '') : [];
    const label = `Erweiterung ${name}`;
    out.push({
      name,
      description: typeof meta.description === 'string' ? meta.description : '',
      departments,
      commands: mdFiles(path.join(root, 'befehle')).map((f) => {
        const { meta: m, body } = parseFrontmatter(f.text);
        return {
          name: f.name,
          description: m.description ?? '',
          ...(m['argument-hint'] ? { argumentHint: m['argument-hint'] } : {}),
          ...(m.model ? { model: m.model } : {}),
          ...(list(m['allowed-tools']) ? { allowedTools: list(m['allowed-tools']) } : {}),
          content: body.trim(),
          source: 'company' as const,
        };
      }),
      agents: mdFiles(path.join(root, 'agenten')).map((f) => {
        const { meta: m, body } = parseFrontmatter(f.text);
        return {
          name: m.name || f.name,
          description: m.description ?? '',
          ...(list(m.tools) ? { tools: list(m.tools) } : {}),
          ...(m.model ? { model: m.model } : {}),
          prompt: body.trim(),
          source: 'company' as const,
        };
      }),
      styles: mdFiles(path.join(root, 'stile')).map((f) => {
        const { meta: m, body } = parseFrontmatter(f.text);
        return { name: m.name || f.name, description: m.description ?? '', content: body.trim(), source: 'company' as const };
      }),
      assistants: mdFiles(path.join(root, 'assistenten')).map((f) => {
        const { meta: m, body } = parseFrontmatter(f.text);
        return {
          id: `erweiterung:${name}:${f.name}`,
          name: m.name || f.name,
          description: m.description ?? '',
          ...(m.icon ? { icon: m.icon } : {}),
          systemPrompt: body.trim(),
          knowledge: list(m.knowledge) ?? [],
          ...(list(m.tools) ? { tools: list(m.tools) } : {}),
          ...(m.starters ? { starters: m.starters.split('|').map((x) => x.trim()).filter(Boolean) } : {}),
          ...(m.outputStyle ? { outputStyle: m.outputStyle } : {}),
        };
      }),
      skillsDir: path.join(root, 'skills'),
      hooks: validateHooks(readJson(path.join(root, 'hooks.json')), label),
      permissions: validatePermissions(readJson(path.join(root, 'rechte.json'))),
    });
  }
  return out;
}

/** Erweiterungen, die für die Abteilung gelten (ohne Abteilungsliste = für alle mit Firmenzugriff). */
export function activeExtensions(all: Extension[], department: string | undefined, companyAccess = true): Extension[] {
  return all.filter((x) => (x.departments.length ? !!department && x.departments.includes(department) : companyAccess));
}

/** Erstes Vorkommen gewinnt (alphabetische Reihenfolge der Erweiterungen). */
export function uniqueByName<T extends { name: string }>(items: T[]): T[] {
  const seen = new Set<string>();
  return items.filter((i) => (seen.has(i.name) ? false : (seen.add(i.name), true)));
}
