import { MemoryFs } from '@bh/fs';
import { describe, expect, it } from 'vitest';
import { createShellService } from '../src/index.js';

function setup() {
  const fs = new MemoryFs('test', {
    'a.txt': 'eins\nzwei\ndrei\n',
    'sub/b.txt': 'Hallo Welt\nzwei Zeilen\n',
    'sub/tief/c.md': '# Titel\n',
  });
  return { fs, shell: createShellService() };
}

describe('Shell (just-bash)', () => {
  it('ls und cat', async () => {
    const { fs, shell } = setup();
    const ls = await shell.run('ls', { fs });
    expect(ls.exitCode).toBe(0);
    expect(ls.stdout).toContain('a.txt');
    expect(ls.stdout).toContain('sub');
    const cat = await shell.run('cat sub/b.txt', { fs });
    expect(cat.stdout).toBe('Hallo Welt\nzwei Zeilen\n');
    expect(cat.changedFiles).toBeUndefined();
  });

  it('Pipes: grep | wc -l', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('cat a.txt sub/b.txt | grep zwei | wc -l', { fs });
    expect(r.stdout.trim()).toBe('2');
  });

  it('cwd relativ zum Arbeitsbereich', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('pwd && cat b.txt', { fs, cwd: 'sub' });
    expect(r.stdout).toContain('/work/sub');
    expect(r.stdout).toContain('Hallo Welt');
  });

  it('echo > neu.txt legt Datei an und meldet changedFiles', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('echo x > neu.txt', { fs });
    expect(r.exitCode).toBe(0);
    expect(await fs.readText('neu.txt')).toBe('x\n');
    expect(r.changedFiles).toEqual([{ path: 'neu.txt', change: 'created' }]);
  });

  it('readOnly verhindert Schreiben', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('echo x > neu.txt', { fs, readOnly: true });
    expect(r.exitCode).not.toBe(0);
    expect(r.stderr).toContain('Nur-Lese-Modus');
    expect(await fs.stat('neu.txt')).toBeNull();
    expect(r.changedFiles).toBeUndefined();
    const rm = await shell.run('rm a.txt', { fs, readOnly: true });
    expect(rm.exitCode).not.toBe(0);
    expect(await fs.stat('a.txt')).not.toBeNull();
  });

  it('sed -i ändert Datei', async () => {
    const { fs, shell } = setup();
    const r = await shell.run("sed -i 's/zwei/ZWEI/' a.txt", { fs });
    expect(r.exitCode).toBe(0);
    expect(await fs.readText('a.txt')).toBe('eins\nZWEI\ndrei\n');
    expect(r.changedFiles).toEqual([{ path: 'a.txt', change: 'modified' }]);
  });

  it('find, rm, mv', async () => {
    const { fs, shell } = setup();
    const f = await shell.run('find . -name "*.md"', { fs });
    expect(f.stdout.trim()).toBe('./sub/tief/c.md');
    const r = await shell.run('rm a.txt && mv sub/b.txt sub/b2.txt', { fs });
    expect(r.exitCode).toBe(0);
    expect(r.changedFiles).toEqual(
      expect.arrayContaining([
        { path: 'a.txt', change: 'deleted' },
        { path: 'sub/b.txt', change: 'deleted' },
        { path: 'sub/b2.txt', change: 'created' },
      ]),
    );
  });

  it('Schleifen-Limit und Zeitlimit', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('while true; do :; done', { fs, timeoutMs: 1500 });
    expect(r.exitCode).not.toBe(0);
  });

  it('kein Netzwerk', async () => {
    const { fs, shell } = setup();
    const r = await shell.run('curl http://example.com', { fs });
    expect(r.exitCode).not.toBe(0);
  });

  it('commands() listet Befehle', () => {
    const { shell } = setup();
    expect(shell.commands!()).toEqual(expect.arrayContaining(['ls', 'grep', 'sed', 'awk']));
    expect(shell.commands!()).not.toContain('python');
    expect(createShellService({ python: { run: async () => ({ stdout: '', stderr: '', durationMs: 0 }) } }).commands!()).toContain('python3');
  });
});
