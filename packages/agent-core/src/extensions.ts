import { basename, type FileSystem, joinPath, MountFs } from '@bh/fs';
import type { AgentDef, CommandDef, GatewayClient, GatewayConfig, HookDef, OutputStyleDef, PermissionRuleSet } from '@bh/model-client';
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

  /** Lädt alle Quellen; spätere Quellen (Ordner, persönlich) überschreiben frühere (Firma) bei gleichem Namen */
  async refresh(): Promise<ExtensionSourceDefs> {
    const results = await Promise.all(this.sources.map((s) => s.load().catch(() => ({}) as Partial<ExtensionSourceDefs>)));
    const merge = <T extends { name: string }>(key: keyof ExtensionSourceDefs) => {
      const m = new Map<string, T>();
      for (const r of results) for (const d of (r[key] ?? []) as unknown as T[]) m.set(d.name.toLowerCase(), d);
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
  return fs instanceof MountFs && fs.size > 1 ? fs.entries().map(([n]) => n) : [''];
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

/** Ordner-Erweiterungen: .harness/befehle|agenten|stile (und kompatibel .claude/commands|agents|output-styles) */
export function workspaceExtensionSource(fs: FileSystem): ExtensionSource {
  return {
    async load() {
      const commands: CommandDef[] = [];
      const agents: AgentDef[] = [];
      const styles: OutputStyleDef[] = [];
      for (const root of roots(fs)) {
        for (const dir of ['.claude/commands', '.harness/befehle']) {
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

export async function loadWorkspaceSettings(fs: FileSystem): Promise<WorkspaceSettings> {
  const merged: WorkspaceSettings = {};
  for (const root of roots(fs)) {
    for (const file of ['.claude/settings.json', WORKSPACE_SETTINGS_FILE]) {
      const text = await fs.readText(joinPath(root, file)).catch(() => null);
      if (!text) continue;
      let s: any;
      try {
        s = JSON.parse(text);
      } catch {
        continue;
      }
      if (s.defaultMode && ['plan', 'readonly', 'ask', 'auto'].includes(s.defaultMode)) merged.defaultMode = s.defaultMode;
      if (s.outputStyle) merged.outputStyle = s.outputStyle;
      if (s.model) merged.model = s.model;
      const p = s.permissions ?? s.berechtigungen;
      if (p) {
        merged.permissions ??= {};
        for (const k of ['allow', 'ask', 'deny'] as const) {
          // Claude-Code-Namen auf unsere Werkzeuge abbilden
          const mapped = (p[k] ?? []).map((r: string) => r.replace(/^Bash\b/, 'Shell').replace(/^LS\b/, 'List'));
          merged.permissions[k] = [...(merged.permissions[k] ?? []), ...mapped];
        }
      }
      if (Array.isArray(s.hooks)) merged.hooks = [...(merged.hooks ?? []), ...s.hooks.map((h: HookDef) => ({ ...h, source: h.source ?? file }))];
    }
  }
  return merged;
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
