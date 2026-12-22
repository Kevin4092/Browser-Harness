import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { sealToken } from '../src/auth.js';
import { loadExtensions } from '../src/extensions.js';
import { parseFrontmatter } from '../src/skills.js';
import { BASE, makeApp } from './helpers.js';

function asUser(m: ReturnType<typeof makeApp>, department: string) {
  const cookie = `bh_session=${sealToken('x'.repeat(40), { user: { id: 'u-' + department, name: 'U', department, roles: [] }, exp: Date.now() + 3_600_000 })}`;
  const fetchImpl = ((u: any, init: any = {}) => m.fetchImpl(u, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } })) as typeof fetch;
  return new GatewayClient({ baseUrl: BASE, fetchImpl });
}

describe('Frontmatter', () => {
  it('liest Schlüssel mit Bindestrich, Anführungszeichen und Rest als Text', () => {
    const { meta, body } = parseFrontmatter('---\ndescription: "Kurz"\nargument-hint: <Datei>\nallowed-tools: Read, Grep\n---\nText $ARGUMENTS\nZeile 2');
    expect(meta).toEqual({ description: 'Kurz', 'argument-hint': '<Datei>', 'allowed-tools': 'Read, Grep' });
    expect(body).toBe('Text $ARGUMENTS\nZeile 2');
    expect(parseFrontmatter('ohne').body).toBe('ohne');
  });
});

describe('Beispiel-Erweiterungen', () => {
  it('buero-grundlagen gilt für alle, buchhaltung nur für die Buchhaltung', async () => {
    const m = makeApp();
    const dev = await asUser(m, 'Entwicklung').config();
    expect(dev.commands!.map((c) => c.name)).toEqual(['brief', 'fristen', 'rechnungen', 'serienbrief', 'vergleichen', 'zusammenfassen']);
    expect(dev.commands!.find((c) => c.name === 'brief')!.argumentHint).toBe('<Empfänger und Anlass>');
    expect(dev.agents).toEqual([{ name: 'korrekturleser', description: expect.stringContaining('Rechtschreibung') }]);
    expect(dev.outputStyles!.map((s) => s.name)).toEqual(['behoerdendeutsch-vermeiden']);
    expect(dev.hooks).toHaveLength(1);
    expect(dev.hooks![0]).toMatchObject({ event: 'PostToolUse', matcher: 'Write|Edit', language: 'shell', source: 'Erweiterung buero-grundlagen' });
    expect(dev.permissions).toBeUndefined();

    const buch = await asUser(m, 'Buchhaltung').config();
    expect(buch.permissions).toEqual({ ask: ['Write(Buchhaltung/**/*.xlsx)'], deny: ['Delete(Belege/**)'] });
  });

  it('liefert Befehle, Agenten und Stile einzeln; 404 wenn unbekannt', async () => {
    const gw = asUser(makeApp(), 'Vertrieb');
    const cmd = await gw.command('brief');
    expect(cmd).toMatchObject({ name: 'brief', source: 'company', allowedTools: ['Read', 'CreateDocument'] });
    expect(cmd.content).toContain('$ARGUMENTS');
    expect(cmd.content).not.toContain('---');
    const agent = await gw.agentDef('korrekturleser');
    expect(agent.tools).toEqual(['Read', 'Grep', 'Glob', 'List']);
    expect(agent.prompt).toContain('Korrekturleser');
    expect((await gw.outputStyle('behoerdendeutsch-vermeiden')).content).toContain('Kurze Sätze');
    await expect(gw.command('gibtsnicht')).rejects.toMatchObject({ status: 404 });
    await expect(gw.command('..')).rejects.toMatchObject({ status: 404 });
  });

  it('Hook-Skript warnt bei ungleicher Semikolonzahl und endet mit Exit 0', async () => {
    const { spawnSync } = await import('node:child_process');
    const h = loadExtensions(path.join(__dirname, '..', 'extensions')).find((e) => e.name === 'buero-grundlagen')!.hooks[0]!;
    const f = path.join(os.tmpdir(), `bh-hook-${Date.now()}.csv`);
    fs.writeFileSync(f, 'a;b;c\n1;2;3\n4;5\n');
    const r = spawnSync('sh', ['-c', h.script], { input: JSON.stringify({ tool_input: { path: f } }), encoding: 'utf8' });
    fs.rmSync(f);
    expect(r.status).toBe(0);
    expect(r.stdout).toContain('Zeile 3');
    const ok = spawnSync('sh', ['-c', h.script], { input: JSON.stringify({ tool_input: { path: 'x.txt' } }), encoding: 'utf8' });
    expect(ok.stdout).toBe('');
  });
});

describe('Eigene Erweiterungsordner', () => {
  function makeExtDir() {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-ext-'));
    const w = (p: string, t: string) => {
      fs.mkdirSync(path.dirname(path.join(dir, p)), { recursive: true });
      fs.writeFileSync(path.join(dir, p), t);
    };
    w('a-alle/erweiterung.json', JSON.stringify({ name: 'a-alle', description: 'Für alle' }));
    w('a-alle/befehle/hallo.md', '---\ndescription: Sagt Hallo\nmodel: klein\n---\nSag Hallo zu $1');
    w('a-alle/hooks.json', JSON.stringify([{ event: 'Stop', language: 'python', script: 'print(1)' }, { event: 'Kaputt', language: 'shell', script: 'x' }]));
    w('b-vertrieb/erweiterung.json', JSON.stringify({ description: 'Vertrieb', departments: ['Vertrieb'] }));
    w('b-vertrieb/befehle/hallo.md', '---\ndescription: Anderer Hallo\n---\nNie sichtbar, da a-alle zuerst kommt');
    w('b-vertrieb/befehle/angebot.md', '---\ndescription: Angebot\n---\nAngebot für $ARGUMENTS');
    w('b-vertrieb/skills/angebote/SKILL.md', '---\nname: angebote\ndescription: Angebote schreiben\n---\n# Angebote');
    w('b-vertrieb/rechte.json', JSON.stringify({ deny: ['Shell(rm *)'], allow: ['Read(**)'] }));
    return dir;
  }

  it('führt nur gültige Erweiterungen zusammen (Listen, Hooks, Rechte, Skills)', async () => {
    const dir = makeExtDir();
    const m = makeApp({ extensionsDir: dir, permissions: { deny: ['Delete(Firma/**)'] }, hooks: [{ event: 'SessionStart', language: 'shell', script: 'echo hi' }], models: [{ id: 'gross', baseUrl: 'http://x/v1' }], planModel: 'gross' });
    const vertrieb = asUser(m, 'Vertrieb');
    const cfg = await vertrieb.config();
    expect(cfg.commands!.map((c) => c.name)).toEqual(['hallo', 'angebot']);
    expect(cfg.hooks!.map((h) => [h.event, h.source])).toEqual([['SessionStart', 'Firma'], ['Stop', 'Erweiterung a-alle']]); // ungültiges Hook-Ereignis verworfen
    expect(cfg.permissions).toEqual({ allow: ['Read(**)'], deny: ['Delete(Firma/**)', 'Shell(rm *)'] });
    expect(cfg.skills.map((s) => s.name)).toContain('angebote');
    expect(cfg.planModel).toBe('gross');
    expect((await vertrieb.skill('angebote')).content).toBe('# Angebote');
    expect((await vertrieb.command('hallo')).description).toBe('Sagt Hallo'); // erste Erweiterung gewinnt
    expect((await vertrieb.command('hallo')).model).toBe('klein');

    const hr = asUser(m, 'Personal');
    const c2 = await hr.config();
    expect(c2.commands!.map((c) => c.name)).toEqual(['hallo']);
    expect(c2.permissions).toEqual({ deny: ['Delete(Firma/**)'] });
    expect(c2.skills.map((s) => s.name)).not.toContain('angebote');
    await expect(hr.skill('angebote')).rejects.toMatchObject({ status: 404 });
    await expect(hr.command('angebot')).rejects.toMatchObject({ status: 404 });
    fs.rmSync(dir, { recursive: true });
  });

  it('Admin sieht die Erweiterungen nur als Liste', async () => {
    const dir = makeExtDir();
    const m = makeApp({ extensionsDir: dir });
    const j = await (await m.app.request(`${BASE}/api/admin/config`)).json();
    expect(j.extensions.map((e: any) => [e.name, e.departments, e.commands.length])).toEqual([['a-alle', [], 1], ['b-vertrieb', ['Vertrieb'], 2]]);
    expect(j.extensions[0].hooks).toBe(1);
    const put = await m.app.request(`${BASE}/api/admin/config`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ extensions: [] }) });
    expect(put.status).toBe(200);
    expect((await (await m.app.request(`${BASE}/api/admin/config`)).json()).extensions).toHaveLength(2); // Änderung wird ignoriert
    fs.rmSync(dir, { recursive: true });
  });

  it('ohne Ordner: leere Listen', async () => {
    const cfg = await asUser(makeApp({ extensionsDir: '/gibt/es/nicht' }), 'X').config();
    expect(cfg.commands).toEqual([]);
    expect(cfg.hooks).toBeUndefined();
  });
});
