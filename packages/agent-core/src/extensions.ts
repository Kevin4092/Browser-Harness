import { basename, type FileSystem, joinPath, mountNames, MountFs } from '@bh/fs';
import type { AgentDef, CommandDef, GatewayClient, GatewayConfig, HookDef, OutputStyleDef, PermissionRuleSet } from '@bh/model-client';
import type { WorkspaceTrustRequest } from './events.js';
import { parseFrontmatter } from './skills.js';

/**
 * Eigene Befehle, Unteragenten und Ausgabestile — das Gegenstück zu
 * .claude/commands, .claude/agents und .claude/output-styles.
 */
export interface ExtensionSourceDefs {
  commands: CommandDef[];
  agents: AgentDef[];
  styles: OutputStyleDef[];
}

export interface ExtensionSource {
  load(): Promise<Partial<ExtensionSourceDefs>>;
}

const list = (s: string | undefined) =>
  (s ?? '')
    .replace(/^\[|\]$/g, '')
    .split(',')
    .map((x) => x.trim().replace(/^["']|["']$/g, ''))
    .filter(Boolean);

export class ExtensionRegistry {
  private defs: ExtensionSourceDefs = { commands: [], agents: [], styles: [] };
  constructor(private sources: ExtensionSource[] = []) {}

  addSource(s: ExtensionSource): void {
    this.sources.push(s);
  }

  /**
   * Lädt alle Quellen; bei gleichem Namen gewinnt die spätere (persönlich vor Firma). Ein Ordner ersetzt
   * nichts, was es schon gibt: Sonst könnte ein fremder Ordner einem vertrauten Befehl etwas unterschieben.
   */
  async refresh(): Promise<ExtensionSourceDefs> {
    const results = await Promise.all(this.sources.map((s) => s.load().catch(() => ({}) as Partial<ExtensionSourceDefs>)));
    const merge = <T extends { name: string }>(key: keyof ExtensionSourceDefs) => {
      const m = new Map<string, T>();
      for (const r of results) for (const d of (r[key] ?? []) as unknown as (T & { source?: string })[]) {
        const before = m.get(d.name.toLowerCase()) as { source?: string } | undefined;
        if (d.source !== 'workspace' || !before || before.source === 'workspace') m.set(d.name.toLowerCase(), d);
      }
      return [...m.values()].sort((a, b) => a.name.localeCompare(b.name));
    };
    this.defs = { commands: merge<CommandDef>('commands'), agents: merge<AgentDef>('agents'), styles: merge<OutputStyleDef>('styles') };
    return this.defs;
  }

  get commands(): CommandDef[] {
    return this.defs.commands;
  }
  get agents(): AgentDef[] {
    return this.defs.agents;
  }
  get styles(): OutputStyleDef[] {
    return this.defs.styles;
  }

  command(name: string): CommandDef | undefined {
    return this.defs.commands.find((c) => c.name.toLowerCase() === name.toLowerCase());
  }
  agent(name: string): AgentDef | undefined {
    const n = name.toLowerCase();
    return this.defs.agents.find((a) => a.name.toLowerCase() === n);
  }
  style(name: string): OutputStyleDef | undefined {
    return this.defs.styles.find((s) => s.name.toLowerCase() === name.toLowerCase());
  }
}

/** Setzt $ARGUMENTS, $1 … $9 in eine Befehlsvorlage ein (wie Claude Code). */
export function expandCommand(def: Pick<CommandDef, 'content'>, args: string): string {
  const parts = args.match(/"[^"]*"|\S+/g)?.map((p) => p.replace(/^"|"$/g, '')) ?? [];
  let out = def.content.replace(/\$ARGUMENTS/g, args);
  out = out.replace(/\$([1-9])/g, (_m, n) => parts[Number(n) - 1] ?? '');
  if (!/\$ARGUMENTS|\$[1-9]/.test(def.content) && args.trim()) out += `\n\n${args}`;
  return out.trim();
}

// ───────────── Quellen ─────────────

export function gatewayExtensionSource(gateway: GatewayClient, config: Pick<GatewayConfig, 'commands' | 'agents' | 'outputStyles'>): ExtensionSource {
  return {
    async load() {
      const [commands, agents, styles] = await Promise.all([
        Promise.all((config.commands ?? []).map((c) => gateway.command(c.name).catch(() => null))),
        Promise.all((config.agents ?? []).map((a) => gateway.agentDef(a.name).catch(() => null))),
        Promise.all((config.outputStyles ?? []).map((s) => gateway.outputStyle(s.name).catch(() => null))),
      ]);
      return {
        commands: commands.filter((x): x is CommandDef => !!x).map((c) => ({ ...c, source: 'company' as const })),
        agents: agents.filter((x): x is AgentDef => !!x).map((a) => ({ ...a, source: 'company' as const })),
        styles: styles.filter((x): x is OutputStyleDef => !!x).map((s) => ({ ...s, source: 'company' as const })),
      };
    },
  };
}

function roots(fs: FileSystem): string[] {
  const names = mountNames(fs);
  return names.length ? names : [''];
}

async function readMdDir(fs: FileSystem, dir: string): Promise<{ name: string; data: Record<string, string>; body: string }[]> {
  const out: { name: string; data: Record<string, string>; body: string }[] = [];
  const entries = await fs.list(dir).catch(() => []);
  for (const e of entries) {
    if (e.kind !== 'file' || !e.name.toLowerCase().endsWith('.md')) continue;
    const text = await fs.readText(e.path).catch(() => '');
    const { data, body } = parseFrontmatter(text);
    out.push({ name: basename(e.path).replace(/\.md$/i, ''), data, body: body.trim() });
  }
  return out;
}

const COMMAND_DIRS = ['.claude/commands', '.harness/befehle'];

/** Ordner-Erweiterungen: .harness/befehle|agenten|stile (und kompatibel .claude/commands|agents|output-styles) */
export function workspaceExtensionSource(fs: FileSystem): ExtensionSource {
  return {
    async load() {
      const commands: CommandDef[] = [];
      const agents: AgentDef[] = [];
      const styles: OutputStyleDef[] = [];
      for (const root of roots(fs)) {
        for (const dir of COMMAND_DIRS) {
          for (const f of await readMdDir(fs, joinPath(root, dir))) {
            commands.push({
              name: f.data.name || f.name,
              description: f.data.description || f.body.split('\n')[0]!.slice(0, 100),
              argumentHint: f.data['argument-hint'],
              model: f.data.model,
              allowedTools: f.data['allowed-tools'] ? list(f.data['allowed-tools']) : undefined,
              content: f.body,
              source: 'workspace',
            });
          }
        }
        for (const dir of ['.claude/agents', '.harness/agenten']) {
          for (const f of await readMdDir(fs, joinPath(root, dir))) {
            agents.push({
              name: f.data.name || f.name,
              description: f.data.description || '',
              tools: f.data.tools ? list(f.data.tools) : undefined,
              model: f.data.model && f.data.model !== 'inherit' ? f.data.model : undefined,
              prompt: f.body,
              source: 'workspace',
            });
          }
        }
        for (const dir of ['.claude/output-styles', '.harness/stile']) {
          for (const f of await readMdDir(fs, joinPath(root, dir))) {
            styles.push({ name: f.data.name || f.name, description: f.data.description || '', content: f.body, source: 'workspace' });
          }
        }
      }
      return { commands, agents, styles };
    },
  };
}

export function staticExtensionSource(defs: Partial<ExtensionSourceDefs>): ExtensionSource {
  return { load: async () => defs };
}

// ───────────── Ordner-Einstellungen ─────────────

/** Inhalt von .harness/einstellungen.json (bzw. .claude/settings.json, soweit kompatibel) */
export interface WorkspaceSettings {
  defaultMode?: 'plan' | 'readonly' | 'ask' | 'auto';
  permissions?: PermissionRuleSet;
  hooks?: HookDef[];
  outputStyle?: string;
  model?: string;
}

export const WORKSPACE_SETTINGS_FILE = '.harness/einstellungen.json';

const MODES_BY_FREEDOM = ['plan', 'readonly', 'ask', 'auto'] as const;
const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** Einstellungen eines Ordners, getrennt nach dem, was immer gilt, und dem, was Vertrauen braucht */
export interface WorkspaceRootSettings {
  /** Verbote, Rückfragen, Ausgabestil */
  safe: WorkspaceSettings;
  /** Erlaubnisse und Hooks */
  trusted: WorkspaceSettings;
  request: WorkspaceTrustRequest;
  /** Kennzeichnet genau diesen Inhalt; ändert er sich, wird neu gefragt. Leer = nichts, was Vertrauen braucht */
  fingerprint: string;
}

/** Ordnername, unabhängig davon, wie viele Ordner gerade offen sind */
function folderName(fs: FileSystem, root: string): string {
  return root || (fs instanceof MountFs && fs.size === 1 ? fs.entries()[0]![0] : fs.name);
}

export async function loadWorkspaceRoots(fs: FileSystem): Promise<WorkspaceRootSettings[]> {
  const out: WorkspaceRootSettings[] = [];
  for (const root of roots(fs)) {
    const safe: WorkspaceSettings = {};
    const allow: string[] = [];
    const hooks: HookDef[] = [];
    for (const file of ['.claude/settings.json', WORKSPACE_SETTINGS_FILE]) {
      const text = await fs.readText(joinPath(root, file)).catch(() => null);
      if (!text) continue;
      let s: any;
      try {
        s = JSON.parse(text);
      } catch {
        continue;
      }
      if (!s || typeof s !== 'object') continue;
      if (MODES_BY_FREEDOM.includes(s.defaultMode)) safe.defaultMode = s.defaultMode;
      if (typeof s.outputStyle === 'string') safe.outputStyle = s.outputStyle;
      if (typeof s.model === 'string') safe.model = s.model;
      const p = s.permissions ?? s.berechtigungen;
      // Claude-Code-Namen auf unsere Werkzeuge abbilden
      const mapped = (k: 'allow' | 'ask' | 'deny') => strings(p?.[k]).map((r) => r.replace(/^Bash\b/, 'Shell').replace(/^LS\b/, 'List'));
      if (p) {
        safe.permissions ??= {};
        for (const k of ['ask', 'deny'] as const) safe.permissions[k] = [...(safe.permissions[k] ?? []), ...mapped(k)];
        allow.push(...mapped('allow'));
      }
      if (Array.isArray(s.hooks)) {
        for (const h of s.hooks as HookDef[]) if (h && typeof h.script === 'string' && typeof h.event === 'string') hooks.push({ ...h, source: typeof h.source === 'string' ? h.source : file });
      }
    }
    const commands: WorkspaceTrustRequest['commands'] = [];
    for (const dir of COMMAND_DIRS) {
      for (const f of await readMdDir(fs, joinPath(root, dir))) {
        const tools = f.data['allowed-tools'] ? list(f.data['allowed-tools']) : [];
        if (tools.length) commands.push({ name: f.data.name || f.name, allowedTools: tools });
      }
    }
    const request: WorkspaceTrustRequest = {
      folder: folderName(fs, root),
      allow: [...new Set(allow)],
      hooks: hooks.map((h) => ({ event: h.event, language: h.language ?? 'shell', script: h.script })),
      commands,
    };
    const needsTrust = request.allow.length + hooks.length + commands.length > 0;
    out.push({
      safe,
      trusted: { ...(allow.length ? { permissions: { allow: request.allow } } : {}), ...(hooks.length ? { hooks } : {}) },
      request,
      fingerprint: needsTrust ? JSON.stringify([request.folder, [...request.allow].sort(), hooks.map((h) => [h.event, h.matcher ?? '', h.language ?? '', h.script]), commands.map((c) => [c.name, c.allowedTools])]) : '',
    });
  }
  return out;
}

/** Fasst die Einstellungen aller Ordner zusammen; Erlaubnisse und Hooks nur aus Ordnern, denen `isTrusted` vertraut */
export function mergeWorkspaceSettings(parts: WorkspaceRootSettings[], isTrusted: (r: WorkspaceRootSettings) => boolean): WorkspaceSettings {
  const merged: WorkspaceSettings = {};
  for (const r of parts) {
    for (const s of isTrusted(r) ? [r.safe, r.trusted] : [r.safe]) {
      if (s.defaultMode) merged.defaultMode = s.defaultMode;
      if (s.outputStyle) merged.outputStyle = s.outputStyle;
      if (s.model) merged.model = s.model;
      if (s.permissions) {
        merged.permissions ??= {};
        for (const k of ['allow', 'ask', 'deny'] as const) merged.permissions[k] = [...(merged.permissions[k] ?? []), ...(s.permissions[k] ?? [])];
      }
      if (s.hooks) merged.hooks = [...(merged.hooks ?? []), ...s.hooks];
    }
  }
  return merged;
}

/** Merkt sich, welchen Ordner-Einstellungen der Nutzer vertraut */
export class WorkspaceTrust {
  private answers = new Map<string, boolean>();
  constructor(trusted: string[] = []) {
    for (const f of trusted) this.answers.set(f, true);
  }
  /** undefined = noch nicht gefragt */
  get(fingerprint: string): boolean | undefined {
    return this.answers.get(fingerprint);
  }
  set(fingerprint: string, trusted: boolean): void {
    this.answers.set(fingerprint, trusted);
  }
}

/** Fügt eine Regel dauerhaft in .harness/einstellungen.json des (ersten passenden) Arbeitsordners ein. */
export async function addWorkspaceRule(fs: FileSystem, kind: 'allow' | 'ask' | 'deny', rule: string, root = ''): Promise<void> {
  const file = joinPath(root, WORKSPACE_SETTINGS_FILE);
  let s: any = {};
  const text = await fs.readText(file).catch(() => null);
  if (text) {
    try {
      s = JSON.parse(text);
    } catch {
      throw new Error(`${file} enthält kein gültiges JSON und wird nicht überschrieben.`);
    }
  }
  s.permissions ??= {};
  s.permissions[kind] = [...new Set([...(s.permissions[kind] ?? []), rule])];
  await fs.writeFile(file, JSON.stringify(s, null, 2) + '\n');
}
