import { describe, expect, it } from 'vitest';
import { glob, MemoryFs, MountFs, normalizePath, ReadOnlyFs } from '../src/index.js';
import { NodeFs } from '../src/node.js';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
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

describe.skipIf(process.platform === 'win32')('NodeFs und Verweise', () => {
  it('Überschreiben behält die Zugriffsrechte der Datei', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'bh-fs-'));
    try {
      writeFileSync(join(dir, 'geheim.txt'), 'alt');
      chmodSync(join(dir, 'geheim.txt'), 0o600);
      await new NodeFs(dir).writeFile('geheim.txt', 'neu');
      expect(readFileSync(join(dir, 'geheim.txt'), 'utf8')).toBe('neu');
      expect(statSync(join(dir, 'geheim.txt')).mode & 0o777).toBe(0o600);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  /** wurzel/ mit Verweisen nach draußen und nach drinnen, draussen/geheim.txt daneben */
  const setup = () => {
    const base = mkdtempSync(join(tmpdir(), 'bh-link-'));
    const root = join(base, 'wurzel');
    const outside = join(base, 'draussen');
    mkdirSync(join(root, 'echt'), { recursive: true });
    mkdirSync(outside);
    writeFileSync(join(outside, 'geheim.txt'), 'geheim');
    writeFileSync(join(root, 'echt', 'a.txt'), 'a');
    symlinkSync(join(outside, 'geheim.txt'), join(root, 'raus.txt'));
    symlinkSync('../draussen', join(root, 'rausordner'));
    symlinkSync(join(outside, 'neu.txt'), join(root, 'haengt.txt'));
    symlinkSync('echt/../../draussen/neu2.txt', join(root, 'haengt2.txt'));
    symlinkSync('echt', join(root, 'rein'));
    symlinkSync('echt/a.txt', join(root, 'rein.txt'));
    return { base, root, outside, fs: new NodeFs(root) };
  };
  const denied = { code: 'EACCES', message: expect.stringContaining('führt aus dem Ordner heraus') };

  it('lehnt Zugriffe durch Verweise nach außen ab und listet sie nicht', async () => {
    const { base, outside, fs } = setup();
    for (const p of ['raus.txt', 'rausordner/geheim.txt']) await expect(fs.readFile(p)).rejects.toMatchObject(denied);
    await expect(fs.stat('raus.txt')).rejects.toMatchObject(denied);
    await expect(fs.list('rausordner')).rejects.toMatchObject(denied);
    for (const p of ['raus.txt', 'haengt.txt', 'haengt2.txt', 'rausordner/neu.txt', 'rausordner/tief/neu.txt']) await expect(fs.writeFile(p, 'x')).rejects.toMatchObject(denied);
    await expect(fs.mkdir('rausordner/neu')).rejects.toMatchObject(denied);
    await expect(fs.move('echt/a.txt', 'rausordner/a.txt')).rejects.toMatchObject(denied);
    await expect(fs.move('rausordner/geheim.txt', 'geklaut.txt')).rejects.toMatchObject(denied);
    await expect(fs.remove('rausordner/geheim.txt')).rejects.toMatchObject(denied);
    expect(readFileSync(join(outside, 'geheim.txt'), 'utf8')).toBe('geheim');
    for (const n of ['neu.txt', 'neu2.txt', 'neu', 'tief', 'a.txt']) expect(existsSync(join(outside, n))).toBe(false);
    expect((await fs.list('')).map((e) => e.name).sort()).toEqual(['echt', 'rein', 'rein.txt']);
    const found: string[] = [];
    for await (const e of fs.walk()) found.push(e.path);
    expect(found.filter((p) => p.includes('raus') || p.includes('geheim'))).toEqual([]);
    rmSync(base, { recursive: true });
  });

  it('folgt Verweisen, die im Ordner bleiben', async () => {
    const { base, root, fs } = setup();
    expect(await fs.readText('rein/a.txt')).toBe('a');
    await fs.writeFile('rein.txt', 'neu');
    expect(await fs.readText('echt/a.txt')).toBe('neu');
    expect(lstatSync(join(root, 'rein.txt')).isSymbolicLink()).toBe(true);
    await fs.writeFile('rein/b.txt', 'b');
    expect(await fs.readText('echt/b.txt')).toBe('b');
    // Auch wenn der Ordner selbst über einen Verweis geöffnet wird
    symlinkSync(root, join(base, 'alias'));
    expect(await new NodeFs(join(base, 'alias')).readText('echt/b.txt')).toBe('b');
    rmSync(base, { recursive: true });
  });

  it('entfernt und verschiebt den Verweis selbst, nie sein Ziel', async () => {
    const { base, root, outside, fs } = setup();
    await fs.remove('raus.txt');
    await fs.remove('rausordner', { recursive: true });
    await fs.remove('rein', { recursive: true });
    await fs.move('haengt.txt', 'echt/verschoben');
    expect(existsSync(join(outside, 'geheim.txt'))).toBe(true);
    expect(existsSync(join(root, 'echt', 'a.txt'))).toBe(true);
    expect(() => lstatSync(join(root, 'raus.txt'))).toThrow();
    expect(lstatSync(join(root, 'echt', 'verschoben')).isSymbolicLink()).toBe(true);
    // Ordner mit Verweisen rekursiv löschen lässt die Ziele stehen
    mkdirSync(join(root, 'mappe'));
    symlinkSync(outside, join(root, 'mappe', 'raus'));
    await fs.remove('mappe', { recursive: true });
    expect(readFileSync(join(outside, 'geheim.txt'), 'utf8')).toBe('geheim');
    rmSync(base, { recursive: true });
  });
});
