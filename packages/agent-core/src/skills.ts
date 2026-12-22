import { type FileSystem, joinPath, mountNames } from '@bh/fs';
import type { GatewayClient, Skill, SkillInfo } from '@bh/model-client';

/** Einfacher Frontmatter-Parser (--- key: value ---), ohne YAML-Abhängigkeit. */
export function parseFrontmatter(text: string): { data: Record<string, string>; body: string } {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?([\s\S]*)$/.exec(text);
  if (!m) return { data: {}, body: text };
  const data: Record<string, string> = {};
  let lastKey = '';
  for (const line of m[1]!.split(/\r?\n/)) {
    const kv = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line);
    if (kv) {
      lastKey = kv[1]!;
      data[lastKey] = kv[2]!.replace(/^["']|["']$/g, '').trim();
    } else if (lastKey && /^\s+\S/.test(line)) {
      data[lastKey] = `${data[lastKey]} ${line.trim()}`.trim();
    }
  }
  return { data, body: m[2]! };
}

export interface SkillSource {
  list(): Promise<SkillInfo[]>;
  load(name: string): Promise<Skill | null>;
}

export class SkillRegistry {
  private cache: SkillInfo[] = [];
  private owner = new Map<string, SkillSource>();
  constructor(private sources: SkillSource[] = []) {}

  addSource(source: SkillSource): void {
    this.sources.push(source);
  }

  async refresh(): Promise<SkillInfo[]> {
    const lists = await Promise.all(this.sources.map((s) => s.list().catch(() => [] as SkillInfo[])));
    // Bei gleichem Namen gewinnt die spätere Quelle; ein Ordner ersetzt aber nichts, was es schon gibt
    const map = new Map<string, SkillInfo>();
    this.owner.clear();
    lists.forEach((l, i) => {
      for (const s of l) {
        const before = map.get(s.name);
        if (s.source === 'workspace' && before && before.source !== 'workspace') continue;
        map.set(s.name, s);
        this.owner.set(s.name, this.sources[i]!);
      }
    });
    this.cache = [...map.values()].sort((a, b) => a.name.localeCompare(b.name));
    return this.cache;
  }

  list(): SkillInfo[] {
    return this.cache;
  }

  async load(name: string): Promise<Skill | null> {
    const owner = this.owner.get(name);
    for (const src of owner ? [owner] : [...this.sources].reverse()) {
      const s = await src.load(name).catch(() => null);
      if (s) return s;
    }
    return null;
  }
}

/** Firmen-Skills vom Gateway */
export function gatewaySkillSource(gateway: GatewayClient, infos: SkillInfo[]): SkillSource {
  return {
    async list() {
      return infos;
    },
    async load(name) {
      if (!infos.some((i) => i.name === name)) return null;
      return gateway.skill(name);
    },
  };
}

/** Skills im Arbeitsordner unter .harness/skills/<name>/SKILL.md */
export function workspaceSkillSource(fs: FileSystem, dir = '.harness/skills'): SkillSource {
  const roots = () => (mountNames(fs).length ? mountNames(fs).map((n) => joinPath(n, dir)) : [dir]);
  return {
    async list() {
      const out: SkillInfo[] = [];
      for (const root of roots()) {
        const entries = await fs.list(root).catch(() => []);
        for (const e of entries) {
          if (e.kind !== 'directory') continue;
          const text = await fs.readText(joinPath(e.path, 'SKILL.md')).catch(() => null);
          if (!text) continue;
          const { data } = parseFrontmatter(text);
          out.push({ name: data.name || e.name, description: data.description || '', source: 'workspace' });
        }
      }
      return out;
    },
    async load(name) {
      for (const root of roots()) {
        const entries = await fs.list(root).catch(() => []);
        for (const e of entries) {
          if (e.kind !== 'directory') continue;
          const text = await fs.readText(joinPath(e.path, 'SKILL.md')).catch(() => null);
          if (!text) continue;
          const { data, body } = parseFrontmatter(text);
          if ((data.name || e.name) !== name) continue;
          const files: Record<string, string> = {};
          for await (const f of fs.walk(e.path, { limit: 50, ignoreNames: [] })) {
            if (f.name === 'SKILL.md' || f.size > 200_000) continue;
            files[f.path.slice(e.path.length + 1)] = await fs.readText(f.path).catch(() => '');
          }
          return { name, description: data.description || '', source: 'workspace', content: body, files };
        }
      }
      return null;
    },
  };
}

/** Feste Skills (z. B. persönliche Skills aus den Einstellungen) */
export function staticSkillSource(skills: Skill[]): SkillSource {
  return {
    async list() {
      return skills.map(({ name, description, source }) => ({ name, description, source }));
    },
    async load(name) {
      return skills.find((s) => s.name === name) ?? null;
    },
  };
}
