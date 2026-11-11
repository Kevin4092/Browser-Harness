import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import type { KnowledgeBase } from '@bh/model-client';

/** Wissenssammlungen werden pro Lauf einmal geladen und zwischengespeichert. */
const baseCache = new WeakMap<object, { at: number; bases: KnowledgeBase[] }>();

async function bases(ctx: ToolContext): Promise<KnowledgeBase[]> {
  const gw = ctx.services.gateway!;
  const c = baseCache.get(gw);
  if (c && Date.now() - c.at < 30_000) return c.bases;
  const { bases } = await gw.knowledgeBases();
  baseCache.set(gw, { at: Date.now(), bases });
  return bases;
}

/** Sammlung über ID oder Namen finden (Modelle nennen gerne den Namen) */
async function resolveBase(ctx: ToolContext, ref: string): Promise<KnowledgeBase | string> {
  const all = await bases(ctx);
  const r = ref.trim().toLowerCase();
  const b = all.find((x) => x.id === ref) ?? all.find((x) => x.name.toLowerCase() === r) ?? all.find((x) => x.name.toLowerCase().includes(r));
  return b ?? `Wissenssammlung "${ref}" nicht gefunden oder kein Zugriff. Verfügbar: ${all.map((x) => `${x.name} (${x.id})`).join(', ') || 'keine'}`;
}

const enabled = ({ services }: { services: ToolContext['services'] }) => !!services.gateway;

export const KnowledgeSearchTool: Tool<{ query: string; base?: string; limit?: number }> = {
  name: 'KnowledgeSearch',
  label: 'Wissen durchsuchen',
  kind: 'read',
  description: `Durchsucht die Wissenssammlungen, auf die der Nutzer Zugriff hat (eigene und mit ihm geteilte: Abteilungswissen, Firmenwissen, Notizen von Kollegen). Nutze es, wenn Fragen zu internen Abläufen, Vorgaben, Kunden, Produkten o. Ä. auftauchen, bevor du rätst. base schränkt auf eine Sammlung ein (Name oder ID).`,
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' }, base: { type: 'string' }, limit: { type: 'integer' } },
    required: ['query'],
  },
  isEnabled: enabled,
  title: (i) => `"${i.query}"${i.base ? ` in ${i.base}` : ''}`,
  async run(i, ctx) {
    let baseIds: string[] | undefined;
    if (i.base) {
      const b = await resolveBase(ctx, i.base);
      if (typeof b === 'string') return errorResult(b);
      baseIds = [b.id];
    }
    const { results } = await ctx.services.gateway!.searchKnowledge(i.query, { baseIds, limit: Math.min(i.limit ?? 8, 25) }, ctx.signal);
    if (!results.length) return { content: `Kein Wissen zu "${i.query}" gefunden.` };
    return {
      content: results
        .map((r) => `- [${r.baseName}] ${r.title} (base: ${r.baseId}, entry: ${r.entryId})\n  ${r.snippet.replace(/\s+/g, ' ').slice(0, 300)}`)
        .join('\n') + '\n\nVollständigen Eintrag mit KnowledgeRead lesen.',
    };
  },
};

export const KnowledgeReadTool: Tool<{ base: string; entry?: string }> = {
  name: 'KnowledgeRead',
  label: 'Wissen lesen',
  kind: 'read',
  description: `Liest einen Eintrag einer Wissenssammlung (base + entry). Ohne entry: Inhaltsverzeichnis der Sammlung.`,
  parameters: { type: 'object', properties: { base: { type: 'string' }, entry: { type: 'string' } }, required: ['base'] },
  isEnabled: enabled,
  title: (i) => `${i.base}${i.entry ? ` / ${i.entry}` : ''}`,
  async run(i, ctx) {
    const b = await resolveBase(ctx, i.base);
    if (typeof b === 'string') return errorResult(b);
    const gw = ctx.services.gateway!;
    if (!i.entry) {
      const { entries } = await gw.knowledgeEntries(b.id);
      return {
        content: `# ${b.name}\n${b.description}\n\n${entries.length ? entries.map((e) => `- ${e.title} (entry: ${e.id})${e.tags.length ? ` [${e.tags.join(', ')}]` : ''}`).join('\n') : '(leer)'}`,
      };
    }
    const e = await gw.knowledgeEntry(b.id, i.entry);
    return {
      content: `# ${e.title}\nSammlung: ${b.name} · Autor: ${e.author.name} · Stand: ${new Date(e.updated).toLocaleDateString('de-DE')}${e.tags.length ? ` · Schlagworte: ${e.tags.join(', ')}` : ''}${e.source ? `\nQuelle: ${e.source}` : ''}\n\n${e.content}`,
    };
  },
};

interface SaveInput {
  base: string;
  title: string;
  content: string;
  tags?: string[];
  source?: string;
  entry?: string;
}

export const KnowledgeSaveTool: Tool<SaveInput> = {
  name: 'KnowledgeSave',
  label: 'Wissen speichern',
  kind: 'write',
  description: `Legt einen Eintrag in einer Wissenssammlung an (oder aktualisiert ihn mit entry). Nur auf Wunsch des Nutzers ("merk dir das für die Abteilung", "leg das im Firmenwissen ab"). Schreibe eigenständige, verständliche Einträge in Markdown (Kontext, Fakten, Quelle), denn Kollegen lesen sie ohne dieses Gespräch. Der Nutzer wird vor dem Speichern gefragt.`,
  parameters: {
    type: 'object',
    properties: {
      base: { type: 'string', description: 'Sammlung (Name oder ID), in die der Nutzer schreiben darf' },
      title: { type: 'string' },
      content: { type: 'string', description: 'Markdown' },
      tags: { type: 'array', items: { type: 'string' } },
      source: { type: 'string', description: 'Herkunft, z. B. "Datei: Verträge/Rahmenvertrag.pdf"' },
      entry: { type: 'string', description: 'ID eines bestehenden Eintrags zum Aktualisieren' },
    },
    required: ['base', 'title', 'content'],
  },
  isEnabled: enabled,
  title: (i) => `${i.title} → ${i.base}`,
  async validate(i, ctx) {
    const b = await resolveBase(ctx, i.base);
    if (typeof b === 'string') return b;
    if (b.myRole === 'reader') return `In "${b.name}" hast du nur Leserechte. Wähle eine Sammlung, in die du schreiben darfst, oder bitte den Besitzer (${b.owner.name}) um Schreibrechte.`;
    return null;
  },
  async preview(i, ctx) {
    const b = await resolveBase(ctx, i.base);
    const name = typeof b === 'string' ? i.base : b.name;
    const who = typeof b === 'string' ? '' : { private: 'nur du', shared: 'du und eingeladene Kollegen', department: `Abteilung ${b.department ?? ''}`.trim(), company: 'die ganze Firma' }[b.visibility];
    return { type: 'text', text: `Sammlung: ${name}${who ? ` (sichtbar für ${who})` : ''}\nTitel: ${i.title}\n\n${i.content}` };
  },
  async run(i, ctx) {
    const b = await resolveBase(ctx, i.base);
    if (typeof b === 'string') return errorResult(b);
    const e = await ctx.services.gateway!.saveKnowledgeEntry(b.id, { title: i.title, content: i.content, tags: i.tags, source: i.source }, i.entry);
    return { content: `Gespeichert in "${b.name}": ${e.title} (entry: ${e.id})` };
  },
};
