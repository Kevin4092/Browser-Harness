import { errorResult, type Tool } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { base64ToBytes, formatSize } from './util.js';

export const GenerateImageTool: Tool<{ prompt: string; path?: string; size?: string }> = {
  name: 'GenerateImage',
  label: 'Bild erzeugen',
  kind: 'write',
  description: `Erzeugt ein Bild mit dem Bildmodell der Firma und speichert es als Datei im Arbeitsordner (Standard: bild.png). prompt möglichst konkret beschreiben (Motiv, Stil, Farben, Format); englische Beschreibungen funktionieren bei vielen Bildmodellen besser. size z. B. "1024x1024", "1792x1024".`,
  parameters: {
    type: 'object',
    properties: {
      prompt: { type: 'string', description: 'Bildbeschreibung' },
      path: { type: 'string', description: 'Zieldatei (.png oder .jpg)' },
      size: { type: 'string' },
    },
    required: ['prompt'],
  },
  isEnabled: ({ services }) => !!services.gateway,
  paths: (i) => [i.path ?? 'bild.png'],
  title: (i) => `${basename(i.path ?? 'bild.png')}: ${i.prompt.slice(0, 60)}`,
  validate(i) {
    const ext = extname(i.path ?? 'bild.png');
    return ['png', 'jpg', 'jpeg', 'webp'].includes(ext) ? null : 'Zieldatei muss .png, .jpg oder .webp sein.';
  },
  async preview(i, ctx) {
    const p = normalizePath(i.path ?? 'bild.png');
    return { type: 'binary', path: p, summary: `Bild erzeugen: ${i.prompt}`, exists: !!(await ctx.fs.stat(p)) };
  },
  async run(i, ctx) {
    const gw = ctx.services.gateway!;
    let path = normalizePath(i.path ?? 'bild.png');
    // nichts überschreiben: bild.png → bild-2.png
    if (!i.path) {
      let n = 2;
      while (await ctx.fs.stat(path)) path = `bild-${n++}.png`;
    }
    const r = await gw.generateImage(i.prompt, { size: i.size, signal: ctx.signal }).catch((e) => e as Error);
    if (r instanceof Error) return errorResult(`Bild konnte nicht erzeugt werden: ${r.message}`);
    const bytes = base64ToBytes(r.data);
    await ctx.workspace.write(path, bytes);
    const url = `data:${r.mimeType};base64,${r.data}`;
    return {
      content: `Bild gespeichert: ${path} (${formatSize(bytes.length)})${r.revisedPrompt ? `\nVerwendete Beschreibung: ${r.revisedPrompt}` : ''}`,
      images: ctx.profile.vision ? [url] : undefined,
      display: { type: 'images', images: [url] },
    };
  },
};
