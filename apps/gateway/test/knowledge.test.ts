import { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { sealToken } from '../src/auth.js';
import { BASE, makeApp } from './helpers.js';

function users() {
  const { fetchImpl: raw } = makeApp();
  const make = (id: string, name: string, department: string) => {
    const cookie = `bh_session=${sealToken('x'.repeat(40), { user: { id, name, department, roles: [] }, exp: Date.now() + 3_600_000 })}`;
    const fetchImpl = ((u: any, init: any = {}) => raw(u, { ...init, headers: { ...(init.headers ?? {}), Cookie: cookie } })) as typeof fetch;
    return new GatewayClient({ baseUrl: BASE, fetchImpl });
  };
  return { anna: make('anna', 'anna', 'Buchhaltung'), bernd: make('bernd', 'bernd', 'Buchhaltung'), clara: make('clara', 'clara', 'Vertrieb') };
}

describe('Wissenssammlungen', () => {
  it('private Sammlung ist für andere unsichtbar', async () => {
    const { anna, bernd } = users();
    const kb = await anna.createKnowledgeBase({ name: 'Privat', visibility: 'private' });
    expect(kb.myRole).toBe('owner');
    expect((await anna.knowledgeBases()).bases).toHaveLength(1);
    expect((await bernd.knowledgeBases()).bases).toHaveLength(0);
    await expect(bernd.knowledgeEntries(kb.id)).rejects.toMatchObject({ status: 404 });
  });

  it('Abteilung und Firma, Rollen und Rechte', async () => {
    const { anna, bernd, clara } = users();
    const dep = await anna.createKnowledgeBase({ name: 'Buchhaltung intern', visibility: 'department', defaultRole: 'reader' });
    expect(dep.department).toBe('Buchhaltung');
    expect((await bernd.knowledgeBases()).bases[0]!.myRole).toBe('reader');
    expect((await clara.knowledgeBases()).bases).toHaveLength(0);
    await expect(bernd.saveKnowledgeEntry(dep.id, { title: 'X', content: 'Y' })).rejects.toMatchObject({ status: 403 });

    const all = await anna.createKnowledgeBase({ name: 'Alle', visibility: 'company', defaultRole: 'editor' });
    const e = await clara.saveKnowledgeEntry(all.id, { title: 'Urlaubsregel', content: 'Urlaub wird im Portal beantragt.', tags: ['HR'] });
    expect(e.author.name).toBe('clara');
    await expect(clara.deleteKnowledgeBase(all.id)).rejects.toMatchObject({ status: 403 });
    await expect(clara.updateKnowledgeBase(all.id, { name: 'Meine' })).rejects.toMatchObject({ status: 403 });
  });

  it('Teilen mit Mitgliedern über das Verzeichnis', async () => {
    const { anna, bernd, clara } = users();
    await bernd.me();
    await clara.me();
    const found = (await anna.searchUsers('cla')).users;
    expect(found).toEqual([{ id: 'clara', name: 'clara', department: 'Vertrieb' }]);
    const kb = await anna.createKnowledgeBase({ name: 'Projekt', visibility: 'shared', members: [{ userId: 'clara', role: 'editor' }, { userId: 'bernd', role: 'reader' }] });
    expect(kb.members.map((m) => [m.name, m.role])).toEqual([['bernd', 'reader'], ['clara', 'editor']]);
    expect((await clara.knowledgeBases()).bases[0]!.myRole).toBe('editor');
    expect((await bernd.knowledgeBases()).bases[0]!.myRole).toBe('reader');
    const upd = await anna.updateKnowledgeBase(kb.id, { members: [] });
    expect(upd.members).toEqual([]);
    expect((await clara.knowledgeBases()).bases).toHaveLength(0);
  });

  it('Einträge anlegen, ändern, suchen, löschen', async () => {
    const { anna, bernd } = users();
    const kb = await anna.createKnowledgeBase({ name: 'Wissen', visibility: 'company', defaultRole: 'reader' });
    const a = await anna.saveKnowledgeEntry(kb.id, { title: 'Kündigungsfrist Mietvertrag', content: 'Die Kündigungsfrist beträgt drei Monate zum Monatsende.', tags: ['Vertrag'], source: 'Datei: Verträge/Miete.pdf' });
    await anna.saveKnowledgeEntry(kb.id, { title: 'Reisekosten', content: 'Bahnfahrten werden in der zweiten Klasse erstattet.' });
    const list = (await bernd.knowledgeEntries(kb.id)).entries;
    expect(list).toHaveLength(2);
    expect((await bernd.knowledgeEntries(kb.id, 'kuendigung')).entries.map((e) => e.title)).toEqual(['Kündigungsfrist Mietvertrag']); // ohne Umlaute gefunden
    const hits = (await bernd.searchKnowledge('Kündigungsfrist Monate')).results;
    expect(hits[0]).toMatchObject({ baseName: 'Wissen', title: 'Kündigungsfrist Mietvertrag', entryId: a.id });
    expect(hits[0]!.snippet).toContain('drei Monate');
    expect((await bernd.searchKnowledge('Kündigung', { baseIds: ['gibtsnicht'] })).results).toEqual([]);
    const full = await bernd.knowledgeEntry(kb.id, a.id);
    expect(full).toMatchObject({ source: 'Datei: Verträge/Miete.pdf', tags: ['Vertrag'] });

    const upd = await anna.saveKnowledgeEntry(kb.id, { title: 'Kündigungsfrist neu', content: 'Jetzt zwei Monate.' }, a.id);
    expect(upd.title).toBe('Kündigungsfrist neu');
    expect((await anna.knowledgeBases()).bases[0]!.entryCount).toBe(2);
    await anna.deleteKnowledgeEntry(kb.id, a.id);
    expect((await anna.knowledgeEntries(kb.id)).entries).toHaveLength(1);
    await anna.deleteKnowledgeBase(kb.id);
    expect((await anna.knowledgeBases()).bases).toHaveLength(0);
  });

  it('prüft Eingaben', async () => {
    const { anna } = users();
    await expect(anna.createKnowledgeBase({ name: '', visibility: 'private' })).rejects.toMatchObject({ status: 400 });
    await expect(anna.createKnowledgeBase({ name: 'x', visibility: 'geheim' as any })).rejects.toMatchObject({ status: 400 });
    const kb = await anna.createKnowledgeBase({ name: 'ok', visibility: 'private' });
    await expect(anna.saveKnowledgeEntry(kb.id, { title: '', content: 'x' })).rejects.toMatchObject({ status: 400 });
  });
});
