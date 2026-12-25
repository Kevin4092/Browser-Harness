import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { sealToken } from '../src/auth.js';
import { BASE, makeApp, post } from './helpers.js';

function setup(raw: Record<string, any> = {}, deps: Parameters<typeof makeApp>[1] = {}) {
  const m = makeApp(raw, deps);
  const as = (id: string, department: string, roles: string[] = []) => {
    const cookie = `bh_session=${sealToken('x'.repeat(40), { user: { id, name: id, department, roles }, exp: Date.now() + 3_600_000 })}`;
    const fetchImpl = ((u: any, init: any = {}) => m.fetchImpl(u, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } })) as typeof fetch;
    return new GatewayClient({ baseUrl: BASE, fetchImpl });
  };
  return { ...m, anna: as('anna', 'Buchhaltung'), bernd: as('bernd', 'Buchhaltung'), clara: as('clara', 'Vertrieb'), admin: as('chef', 'Leitung', ['admin']) };
}

const base = { name: 'Helfer', description: 'd', systemPrompt: 'Du hilfst.' };

describe('Assistenten', () => {
  it('Sichtbarkeit: private, Abteilung, Firma', async () => {
    const { anna, bernd, clara, admin } = setup({ extensionsDir: '/nix' });
    const priv = await anna.saveAssistant({ ...base, name: 'Privat' });
    expect(priv).toMatchObject({ source: 'personal', visibility: 'private', editable: true, owner: { id: 'anna' } });
    await anna.saveAssistant({ ...base, name: 'Abteilung', visibility: 'department' });
    await admin.saveAssistant({ ...base, name: 'Firma', visibility: 'company', icon: 'Scales', starters: ['Hallo'], tools: ['Read'] });

    const names = async (c: GatewayClient) => (await c.assistantList()).assistants.map((a) => a.name).sort();
    expect(await names(anna)).toEqual(['Abteilung', 'Firma', 'Privat']);
    expect(await names(bernd)).toEqual(['Abteilung', 'Firma']); // gleiche Abteilung, aber nicht privat
    expect(await names(clara)).toEqual(['Firma']);
    const firma = (await clara.assistantList()).assistants[0]!;
    expect(firma).toMatchObject({ source: 'company', editable: false, icon: 'Scales', starters: ['Hallo'], tools: ['Read'] });
    expect((await (await admin.assistantList()).assistants.find((a) => a.name === 'Firma')!).editable).toBe(true);
  });

  it('Rechte beim Ändern und Löschen', async () => {
    const { anna, bernd, clara, admin } = setup({ extensionsDir: '/nix' });
    const a = await anna.saveAssistant({ ...base, visibility: 'company' }).catch((e) => e);
    expect(a.status).toBe(400); // Firmenassistenten nur durch Admins
    const dep = await anna.saveAssistant({ ...base, visibility: 'department' });
    await expect(bernd.saveAssistant({ ...base, id: dep.id, name: 'Fremd' })).rejects.toMatchObject({ status: 403 });
    await expect(bernd.deleteAssistant(dep.id)).rejects.toMatchObject({ status: 403 });
    await expect(clara.deleteAssistant(dep.id)).rejects.toMatchObject({ status: 404 }); // nicht sichtbar
    const upd = await anna.saveAssistant({ ...base, id: dep.id, name: 'Neu', visibility: 'private' });
    expect(upd.name).toBe('Neu');
    expect((await bernd.assistantList()).assistants).toHaveLength(0);

    const firma = await admin.saveAssistant({ ...base, visibility: 'company' });
    await expect(anna.deleteAssistant(firma.id)).rejects.toMatchObject({ status: 403 });
    await admin.deleteAssistant(firma.id);
    await anna.deleteAssistant(dep.id);
    expect((await anna.assistantList()).assistants).toHaveLength(0);
  });

  it('Admin darf Firmenassistenten anderer Admins ändern', async () => {
    const m = setup({ extensionsDir: '/nix' });
    const admin2 = (() => {
      const cookie = `bh_session=${sealToken('x'.repeat(40), { user: { id: 'chef2', name: 'c2', department: 'X', roles: ['admin'] }, exp: Date.now() + 3_600_000 })}`;
      return new GatewayClient({ baseUrl: BASE, fetchImpl: ((u: any, i: any = {}) => m.fetchImpl(u, { ...i, headers: { ...(i.headers ?? {}), Cookie: cookie } })) as typeof fetch });
    })();
    const f = await m.admin.saveAssistant({ ...base, visibility: 'company' });
    expect((await admin2.saveAssistant({ ...base, id: f.id, name: 'Geändert', visibility: 'company' })).name).toBe('Geändert');
  });

  it('prüft Eingaben', async () => {
    const { anna } = setup({ extensionsDir: '/nix' });
    await expect(anna.saveAssistant({ ...base, name: '' })).rejects.toMatchObject({ status: 400 });
    await expect(anna.saveAssistant({ ...base, systemPrompt: 'x'.repeat(30_000) })).rejects.toMatchObject({ status: 400 });
    await expect(anna.saveAssistant({ ...base, starters: Array(9).fill('a') })).rejects.toMatchObject({ status: 400 });
    await expect(anna.saveAssistant({ ...base, visibility: 'geheim' as any })).rejects.toMatchObject({ status: 400 });
  });

  it('Assistenten aus Erweiterungen: nicht editierbar, Sammlungsnamen werden aufgelöst', async () => {
    const { anna, clara } = setup();
    const kb = await anna.createKnowledgeBase({ name: 'Verträge', visibility: 'department' });
    const mine = (await anna.assistantList()).assistants;
    const v = mine.find((a) => a.name === 'Vertragsprüfer')!;
    expect(v).toMatchObject({ id: 'erweiterung:buero-grundlagen:vertragspruefer', icon: 'Scales', source: 'company', editable: false, outputStyle: 'behoerdendeutsch-vermeiden' });
    expect(v.tools).toEqual(['Read', 'Glob', 'Grep', 'List', 'Compare', 'KnowledgeSearch', 'KnowledgeRead']);
    expect(v.starters).toHaveLength(3);
    expect(v.systemPrompt).toContain('Prüfer für Verträge');
    expect(v.knowledgeBases).toEqual([kb.id]);
    expect(mine.map((a) => a.name)).toContain('Briefe & E-Mails');
    // Kollege aus anderer Abteilung darf die Sammlung nicht lesen: kein Verweis
    expect((await clara.assistantList()).assistants.find((a) => a.name === 'Vertragsprüfer')!.knowledgeBases).toBeUndefined();
    await expect(anna.deleteAssistant(v.id)).rejects.toMatchObject({ status: 403 });
    await expect(anna.saveAssistant({ ...base, id: v.id })).rejects.toMatchObject({ status: 403 });
  });

  it('erscheinen in /api/config', async () => {
    const { anna } = setup();
    await anna.saveAssistant({ ...base, name: 'Eigener' });
    const cfg = await anna.config();
    expect(cfg.assistants!.map((a) => a.name)).toEqual(
      expect.arrayContaining([
        'Vertragsprüfer',
        'Briefe & E-Mails',
        'Protokoll & Aufgaben',
        'Rechnungen & Zahlen',
        'Präsentationen',
        'Angebote & Vertrieb',
        'Übersetzer & Lektor',
        'Recherche & Wissen',
        'Eigener',
      ]),
    );
    const builtin = cfg.assistants!.filter((a) => a.id.startsWith('erweiterung:buero-grundlagen:'));
    expect(builtin).toHaveLength(8);
    for (const a of builtin) {
      expect(a.description.length).toBeGreaterThan(10);
      expect(a.starters?.length).toBe(3);
      expect(a.systemPrompt.length).toBeGreaterThan(50);
    }
  });
});

describe('Ankündigungen', () => {
  it('aus Konfiguration, per Admin überschreibbar, Ablauf', async () => {
    const m = setup({ announcements: [{ id: 'a1', text: 'Wartung am Freitag', level: 'warnung' }, { id: 'a2', text: 'Alt', level: 'info', until: Date.now() - 1000 }] });
    expect((await m.anna.config()).announcements).toEqual([{ id: 'a1', text: 'Wartung am Freitag', level: 'warnung' }]);

    await m.admin.setAnnouncements([
      { id: 'n1', text: 'Neu', level: 'wichtig', until: Date.now() + 60_000, dismissible: false },
      { id: 'n2', text: 'Vorbei', level: 'info', until: Date.now() - 1 },
    ]);
    const a = (await m.clara.config()).announcements!;
    expect(a.map((x) => x.id)).toEqual(['n1']);
    expect(a[0]).toMatchObject({ level: 'wichtig', dismissible: false });
    await m.admin.setAnnouncements([]);
    expect((await m.anna.config()).announcements).toEqual([]);
  });

  it('nur Administratoren, gültige Eingaben', async () => {
    const m = setup();
    await expect(m.anna.setAnnouncements([{ id: 'x', text: 'Hi', level: 'info' }])).rejects.toMatchObject({ status: 403 });
    await expect(m.admin.setAnnouncements([{ id: 'x', text: '', level: 'info' }])).rejects.toMatchObject({ status: 400 });
    expect((await post(m.app, '/api/admin/announcements', {})).status).toBe(404); // nur PUT
  });
});
