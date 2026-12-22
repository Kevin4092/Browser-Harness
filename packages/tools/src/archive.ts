import { type Tool, type ToolContext, type UnpackResult } from '@bh/agent-core';
import { basename, dirname, extname, isInside, joinPath, normalizePath } from '@bh/fs';
import { filesUnder } from './files.js';
import { formatSize, freePath, shortList } from './util.js';

interface UnpackInput {
  paths: string[];
  to?: string;
}

const KINDS = ['zip', 'eml', 'msg'];

/** Ohne Angabe: Ordner neben der Datei, benannt wie sie */
const targetDir = (path: string, to?: string) => (to !== undefined ? normalizePath(to) : joinPath(dirname(path), basename(path).replace(/\.\w+$/, '')));

async function open(i: UnpackInput, ctx: ToolContext): Promise<{ path: string; dir: string; content: UnpackResult }[]> {
  const out = [];
  for (const raw of i.paths) {
    const path = normalizePath(raw);
    try {
      out.push({ path, dir: targetDir(path, i.to), content: await ctx.services.documents!.unpack!(await ctx.fs.readFile(path), path) });
    } catch (e) {
      throw new Error(`${path}: ${(e as Error).message}`);
    }
  }
  return out;
}

const skippedText = (items: { content: UnpackResult }[]) => {
  const skipped = items.flatMap((x) => x.content.skipped.map((s) => `${s.name} (${s.reason})`));
  return skipped.length ? [`Ausgelassen:\n${shortList(skipped)}`] : [];
};

export const UnpackTool: Tool<UnpackInput> = {
  name: 'Unpack',
  label: 'Entpacken',
  kind: 'write',
  description: `Entpackt ZIP-Archive und speichert die Anhänge von E-Mails (.eml, .msg) als Dateien. Mehrere Dateien auf einmal sind möglich, z. B. alle Mails eines Ordners.
- to: Zielordner; ohne Angabe entsteht je Datei ein gleichnamiger Ordner daneben.
- Überschreibt nichts: Gibt es einen Namen schon, wird " (2)" angehängt. Programme und in Mails eingebettete Bilder (Logos) werden ausgelassen.`,
  parameters: {
    type: 'object',
    properties: { paths: { type: 'array', items: { type: 'string' }, description: 'ZIP- oder E-Mail-Dateien' }, to: { type: 'string' } },
    required: ['paths'],
  },
  isEnabled: ({ services }) => !!services.documents?.unpack,
  paths: (i) => (i.paths ?? []).flatMap((p) => [p, joinPath(targetDir(normalizePath(p), i.to), basename(p))]),
  title: (i) => (i.paths?.length === 1 ? basename(i.paths[0]!) : `${i.paths?.length ?? 0} Dateien`),
  async validate(i, ctx) {
    if (!i.paths.length) return 'paths ist leer.';
    for (const p of i.paths) {
      if (!KINDS.includes(extname(p))) return `${p}: Entpacken geht nur bei .zip, .eml und .msg.`;
      if ((await ctx.fs.stat(normalizePath(p)))?.kind !== 'file') return `Datei nicht gefunden: ${p}`;
    }
    return null;
  },
  async preview(i, ctx) {
    const items = await open(i, ctx);
    const files = items.flatMap((x) => x.content.files.map((f) => `${joinPath(x.dir, f.path)} (${formatSize(f.bytes.length)})`));
    return { type: 'text', text: [files.length ? `${files.length} ${files.length === 1 ? 'Datei' : 'Dateien'}:\n${shortList(files, 15)}` : 'Keine Dateien zum Entpacken.', ...skippedText(items)].join('\n\n') };
  },
  async run(i, ctx) {
    const items = await open(i, ctx);
    const taken = new Set<string>();
    const written: string[] = [];
    for (const x of items) {
      for (const f of x.content.files) {
        ctx.signal.throwIfAborted();
        const path = await freePath(ctx, joinPath(x.dir, f.path), taken);
        await ctx.workspace.write(path, f.bytes, false);
        written.push(path);
      }
    }
    const head = written.length ? `${written.length} ${written.length === 1 ? 'Datei' : 'Dateien'} entpackt:\n${shortList(written, 100)}` : 'Es gab keine Dateien zum Entpacken.';
    return { content: [head, ...skippedText(items)].join('\n'), display: { type: 'files', paths: written } };
  },
};

export const ZipTool: Tool<{ paths: string[]; output_path: string }> = {
  name: 'Zip',
  label: 'ZIP erstellen',
  kind: 'write',
  description: 'Packt Dateien und Ordner in ein neues ZIP-Archiv, z. B. zum Verschicken. Die Originale bleiben. Überschreibt nichts.',
  parameters: {
    type: 'object',
    properties: { paths: { type: 'array', items: { type: 'string' } }, output_path: { type: 'string', description: 'z. B. "Unterlagen.zip"' } },
    required: ['paths', 'output_path'],
  },
  isEnabled: ({ services }) => !!services.documents?.pack,
  paths: (i) => [...(i.paths ?? []), i.output_path],
  title: (i) => basename(i.output_path),
  async validate(i, ctx) {
    if (!i.paths.length) return 'paths ist leer.';
    if (extname(i.output_path) !== 'zip') return 'output_path muss auf .zip enden.';
    if (await ctx.fs.stat(normalizePath(i.output_path))) return `Gibt es schon: ${i.output_path}. Wähle einen anderen Namen.`;
    for (const p of i.paths) if (!(await ctx.fs.stat(normalizePath(p)))) return `Nicht gefunden: ${p}`;
    return null;
  },
  async preview(i, ctx) {
    const all = (await Promise.all(i.paths.map((p) => filesUnder(ctx, normalizePath(p))))).flatMap((x) => x.files);
    return { type: 'binary', path: normalizePath(i.output_path), summary: `${all.length} ${all.length === 1 ? 'Datei' : 'Dateien'}:\n${shortList(all.map((f) => f.path), 15)}`, exists: false };
  },
  async run(i, ctx) {
    const out = normalizePath(i.output_path);
    const names = new Set<string>();
    const seen = new Set<string>();
    const files: { path: string; bytes: Uint8Array }[] = [];
    for (const raw of i.paths) {
      const root = normalizePath(raw);
      for (const f of (await filesUnder(ctx, root)).files) {
        // Datei einzeln und zusätzlich über ihren Ordner genannt: nur einmal aufnehmen
        if (seen.has(f.path)) continue;
        seen.add(f.path);
        const inside = f.path !== root && isInside(f.path, root);
        let name = inside ? joinPath(basename(root), f.path.slice(root ? root.length + 1 : 0)) : basename(f.path);
        for (let n = 2, base = name; names.has(name.toLowerCase()); n++) name = base.replace(/(\.\w+)?$/, ` (${n})$1`);
        names.add(name.toLowerCase());
        files.push({ path: name, bytes: await ctx.fs.readFile(f.path) });
      }
    }
    const bytes = await ctx.services.documents!.pack!(files);
    await ctx.workspace.write(out, bytes, false);
    return { content: `${out} erstellt (${files.length} ${files.length === 1 ? 'Datei' : 'Dateien'}, ${formatSize(bytes.length)}).`, display: { type: 'document', path: out, format: 'zip' } };
  },
};
