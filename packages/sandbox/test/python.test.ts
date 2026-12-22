import { MemoryFs } from '@bh/fs';
import { afterAll, describe, expect, it } from 'vitest';
import { createNodePythonService } from '../src/node.js';

const py = createNodePythonService();
afterAll(() => py.dispose());

describe('Python in Node bleibt im eigenen Prozess gefangen', () => {
  const js = async (code: string) => {
    const r = await py.run(`import js\ntry:\n    r = str(js.eval(${JSON.stringify(code)}))\nexcept Exception as e:\n    r = 'FEHLER ' + str(e)\nr`, { fs: new MemoryFs('t') });
    return `${r.result}${r.error ?? ''}`;
  };
  it('kann keine Programme starten, nichts lesen oder schreiben und sieht keine Umgebung', async () => {
    process.env.BH_TEST_GEHEIM = 'streng-geheim';
    const mod = (m: string) => `process.getBuiltinModule('${m}')`;
    expect(await js(`${mod('child_process')}.execSync('echo raus').toString()`)).toMatch(/FEHLER.*(restricted|denied|permission)/i);
    expect(await js(`${mod('fs')}.readFileSync('/etc/hostname', 'utf8')`)).toMatch(/FEHLER.*(restricted|denied|permission)/i);
    expect(await js(`${mod('fs')}.writeFileSync('/tmp/bh-darf-nicht-da-sein', 'x')`)).toMatch(/FEHLER.*(restricted|denied|permission)/i);
    expect(await js(`new (${mod('worker_threads')}.Worker)('1', { eval: true })`)).toMatch(/FEHLER.*(restricted|denied|permission)/i);
    expect(await js('JSON.stringify(process.env)')).not.toContain('streng-geheim');
    expect(await js('typeof process.kill')).toContain('undefined');
    delete process.env.BH_TEST_GEHEIM;
  }, 120_000);
  it.skipIf(Number(process.versions.node.split('.')[0]) < 25)('hat ab Node 25 kein Netz', async () => {
    const r = await py.run("import js\ntry:\n    await js.fetch('http://127.0.0.1:9/')\n    r = 'offen'\nexcept Exception as e:\n    r = str(getattr(e, 'cause', '')) + str(e)\nr", { fs: new MemoryFs('t') });
    const net = await js("new Promise(() => 0) && process.permission.has('net')");
    expect(r.result).not.toContain('offen');
    expect(net).toMatch(/false/i);
  }, 120_000);
});

describe('Python (Pyodide in Node, nur Kern)', () => {
  it('rechnet und liefert result sowie stdout', async () => {
    const fs = new MemoryFs('t');
    const chunks: string[] = [];
    const r = await py.run('print("Hallo")\n1 + 2', { fs, onOutput: (_s, t) => chunks.push(t) });
    expect(r.error).toBeUndefined();
    expect(r.stdout).toBe('Hallo\n');
    expect(r.result).toBe('3');
    expect(chunks.join('')).toBe('Hallo\n');
  }, 120_000);

  it('liest und schreibt Dateien unter /work und meldet changedFiles', async () => {
    const fs = new MemoryFs('t', { 'daten/in.txt': 'abc', 'weg.txt': 'x' });
    const r = await py.run(
      `
import os
s = open('daten/in.txt').read()
open('daten/out.txt', 'w').write(s.upper())
open('in.txt', 'w').write('neu')
os.remove('weg.txt')
os.makedirs('leer/ordner', exist_ok=True)
print(os.getcwd())
`,
      { fs },
    );
    expect(r.error).toBeUndefined();
    expect(r.stdout.trim()).toBe('/work');
    expect(await fs.readText('daten/out.txt')).toBe('ABC');
    expect(await fs.stat('weg.txt')).toBeNull();
    expect((await fs.stat('leer/ordner'))?.kind).toBe('directory');
    expect(r.changedFiles).toEqual(
      expect.arrayContaining([
        { path: 'daten/out.txt', change: 'created' },
        { path: 'in.txt', change: 'created' },
        { path: 'weg.txt', change: 'deleted' },
      ]),
    );
  }, 120_000);

  it('spiegelt inkrementell: externe Änderungen und Python-Änderungen im Folgelauf', async () => {
    const fs = new MemoryFs('t', { 'a.txt': '1' });
    await py.run("open('b.txt','w').write('von python')", { fs });
    await fs.writeFile('a.txt', 'extern geändert');
    const r = await py.run("print(open('a.txt').read(), open('b.txt').read())", { fs });
    expect(r.stdout.trim()).toBe('extern geändert von python');
    expect(r.changedFiles).toBeUndefined();
  }, 120_000);

  it('Unterordner als cwd', async () => {
    const fs = new MemoryFs('t', { 'sub/x.txt': 'X' });
    const r = await py.run("print(open('x.txt').read())", { fs, cwd: 'sub' } as never);
    expect(r.stdout.trim()).toBe('X');
  }, 120_000);

  it('Fehler mit gekürztem Traceback', async () => {
    const fs = new MemoryFs('t');
    const r = await py.run('def f():\n    raise ValueError("kaputt")\nf()', { fs });
    expect(r.error).toContain('Traceback');
    expect(r.error).toContain('ValueError: kaputt');
    expect(r.error).toContain('<skript>');
    expect(r.error).not.toContain('_pyodide');
    // der Dienst bleibt danach benutzbar
    expect((await py.run('2*21', { fs })).result).toBe('42');
  }, 120_000);

  it('readOnly schreibt nichts zurück und meldet es', async () => {
    const fs = new MemoryFs('t', { 'a.txt': 'orig' });
    const r = await py.run("open('a.txt','w').write('x'); open('neu.txt','w').write('y')", { fs, readOnly: true });
    expect(r.changedFiles).toBeUndefined();
    expect(r.error).toContain('Nur-Lese-Modus');
    expect(await fs.readText('a.txt')).toBe('orig');
    expect(await fs.stat('neu.txt')).toBeNull();
    // Folgelauf sieht wieder den Originalzustand
    const r2 = await py.run("import os; print(open('a.txt').read(), os.path.exists('neu.txt'))", { fs, readOnly: true });
    expect(r2.stdout.trim()).toBe('orig False');
  }, 120_000);

  it('ignorierte Ordner werden nicht gespiegelt', async () => {
    const fs = new MemoryFs('t', { 'node_modules/x.txt': 'x', 'ok.txt': 'ok' });
    const r = await py.run("import os; print(sorted(os.listdir('.')))", { fs });
    expect(r.stdout.trim()).toBe("['ok.txt']");
  }, 120_000);

  it('Zeitlimit beendet Python, danach geht es weiter', async () => {
    const fs = new MemoryFs('t');
    const r = await py.run('while True:\n    pass', { fs, timeoutMs: 1500 });
    expect(r.error).toContain('Zeitüberschreitung');
    const r2 = await py.run('1+1', { fs });
    expect(r2.result).toBe('2');
  }, 120_000);

  it('Abbruch per AbortSignal', async () => {
    const fs = new MemoryFs('t');
    const ac = new AbortController();
    setTimeout(() => ac.abort(), 1500);
    const r = await py.run('while True:\n    pass', { fs, signal: ac.signal });
    expect(r.error).toContain('Abgebrochen');
  }, 120_000);

  it('Shell ruft python über den Dienst auf', async () => {
    const { createShellService } = await import('../src/shell.js');
    const shell = createShellService({ python: py });
    const fs = new MemoryFs('t', { 'skript.py': 'print(open("d.txt").read().strip() + "!")', 'd.txt': 'hi' });
    const a = await shell.run('python3 skript.py && python -c "open(\'e.txt\',\'w\').write(\'1\')"', { fs });
    expect(a.stdout).toBe('hi!\n');
    expect(a.changedFiles).toEqual([{ path: 'e.txt', change: 'created' }]);
    const b = await shell.run('echo "print(6*7)" | python3 -', { fs });
    expect(b.stdout.trim()).toBe('42');
  }, 120_000);
});

describe('Python mit Paketen (braucht Pyodide-Pakete / Netzwerk)', () => {
  let netOk = false;
  it('prüft Verfügbarkeit', async () => {
    const r = await py.run('import numpy as np\nint(np.arange(4).sum())', { fs: new MemoryFs('t'), timeoutMs: 60_000 });
    netOk = r.error === undefined;
    if (netOk) expect(r.result).toBe('6');
  }, 120_000);

  it('pandas/matplotlib (nur wenn verfügbar)', async (ctx) => {
    if (!netOk) return ctx.skip();
    const fs = new MemoryFs('t', { 'z.csv': 'a,b\n1,2\n3,4\n' });
    const r = await py.run(
      "import pandas as pd, matplotlib.pyplot as plt\ndf = pd.read_csv('z.csv')\nplt.plot(df.a, df.b)\nint(df.b.sum())",
      { fs, timeoutMs: 100_000 },
    );
    expect(r.result).toBe('6');
    expect(r.images?.[0]).toMatch(/^data:image\/png;base64,/);
  }, 150_000);
});
