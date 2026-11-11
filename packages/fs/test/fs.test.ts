import { describe, expect, it } from 'vitest';
import { glob, MemoryFs, MountFs, normalizePath, ReadOnlyFs } from '../src/index.js';
import { NodeFs } from '../src/node.js';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

describe('Pfade', () => {
  it('normalisiert und verhindert Ausbruch', () => {
    expect(normalizePath('./a//b/../c\\d')).toBe('a/c/d');
    expect(normalizePath('/x/y/')).toBe('x/y');
    expect(() => normalizePath('../geheim')).toThrow(/verlässt/);
    expect(() => normalizePath('a/../../b')).toThrow();
  });
});

describe('MemoryFs', () => {
  it('schreibt, listet, verschiebt und löscht', async () => {
    const fs = new MemoryFs('t', { 'a/b.txt': 'hallo', 'z.md': '# x' });
    expect(await fs.readText('a/b.txt')).toBe('hallo');
    expect((await fs.list('')).map((e) => e.name)).toEqual(['a', 'z.md']);
    await fs.move('a', 'c');
    expect(await fs.stat('a/b.txt')).toBeNull();
    expect(await fs.readText('c/b.txt')).toBe('hallo');
    await expect(fs.remove('c')).rejects.toThrow(/nicht leer/);
    await fs.remove('c', { recursive: true });
    expect(Object.keys(fs.snapshot())).toEqual(['z.md']);
  });

  it('walk ignoriert Standardordner und Office-Sperrdateien', async () => {
    const fs = new MemoryFs('t', { 'x.txt': '1', 'node_modules/p.js': '', '.papierkorb/alt.txt': '', '~$Angebot.docx': '' });
    const all: string[] = [];
    for await (const f of fs.walk()) all.push(f.path);
    expect(all).toEqual(['x.txt']);
  });

  it('dekodiert Windows-1252', async () => {
    const fs = new MemoryFs('t', { 'alt.txt': new Uint8Array([0x47, 0x72, 0xfc, 0xdf, 0x65]) });
    expect(await fs.readText('alt.txt')).toBe('Grüße');
  });
});

describe('glob', () => {
  it('findet Dateien ohne Groß-/Kleinschreibung', async () => {
    const fs = new MemoryFs('t', { 'Rechnungen/2026/R1.PDF': 'x', 'Rechnungen/notiz.txt': 'y', 'a.pdf': 'z' });
    expect((await glob(fs, '*.pdf')).map((f) => f.path).sort()).toEqual(['Rechnungen/2026/R1.PDF', 'a.pdf']);
    expect((await glob(fs, 'Rechnungen/**/*.pdf')).map((f) => f.path)).toEqual(['Rechnungen/2026/R1.PDF']);
  });
});

describe('MountFs', () => {
  it('ein Ordner = direkte Pfade, mehrere = Präfix', async () => {
    const m = new MountFs();
    m.mount(new MemoryFs('Eins', { 'a.txt': '1' }));
    expect(await m.readText('a.txt')).toBe('1');
    m.mount(new MemoryFs('Zwei', { 'b.txt': '2' }));
    expect(await m.readText('Zwei/b.txt')).toBe('2');
    expect((await m.list('')).map((e) => e.name)).toEqual(['Eins', 'Zwei']);
    await m.move('Eins/a.txt', 'Zwei/a.txt');
    expect(await m.readText('Zwei/a.txt')).toBe('1');
    await expect(m.readFile('Drei/x')).rejects.toThrow(/Unbekannter Arbeitsordner/);
  });
});

describe('ReadOnlyFs und NodeFs', () => {
  it('ReadOnlyFs verweigert Schreiben', async () => {
    const ro = new ReadOnlyFs(new MemoryFs('t', { 'a.txt': '1' }));
    expect(await ro.readText('a.txt')).toBe('1');
    await expect(ro.writeFile('a.txt', '2')).rejects.toThrow(/Nur-Lese/);
  });
  it('NodeFs arbeitet auf echten Ordnern', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bh-'));
    writeFileSync(join(dir, 'x.txt'), 'inhalt');
    const fs = new NodeFs(dir);
    expect(await fs.readText('x.txt')).toBe('inhalt');
    await fs.writeFile('sub/neu.txt', 'n');
    expect((await fs.list('sub'))[0]!.name).toBe('neu.txt');
    await fs.move('sub/neu.txt', 'neu2.txt');
    expect(await fs.readText('neu2.txt')).toBe('n');
  });
});
