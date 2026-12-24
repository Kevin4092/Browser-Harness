import { newSessionState } from '@bh/agent-core';
import { describe, expect, it, vi } from 'vitest';
import { type DirLike, type FileLike, OpfsCheckpointStore, userRoot } from '../src/agent/stores/checkpoints';
import { RecentFolderStore, relativeTime } from '../src/agent/stores/folders';
import { DB, lazyKV, MemoryKV, userStorage, userTag } from '../src/agent/stores/kv';
import { filterSessions, SessionStore, slimToolEntry } from '../src/agent/stores/sessions';
import { DEFAULT_SETTINGS, sanitizeSettings, SettingsStore, skillName } from '../src/agent/stores/settings';
import { IdbTextCache } from '../src/agent/stores/text-cache';
import { IdbVectorStore } from '../src/agent/stores/vector-store';
import { AppController } from '../src/state/app';

/** Namen der geöffneten Datenbanken mitschreiben */
const opened = vi.hoisted(() => [] as string[]);
vi.mock('../src/agent/stores/kv', async (load) => {
  const kv = await load<typeof import('../src/agent/stores/kv')>();
  return { ...kv, openKV: (db: string) => (opened.push(db), new kv.MemoryKV()) };
});

/** OPFS im Arbeitsspeicher nachgebildet */
class FakeDir implements DirLike {
  dirs = new Map<string, FakeDir>();
  files = new Map<string, Uint8Array>();
  async getDirectoryHandle(name: string, o?: { create?: boolean }) {
    let d = this.dirs.get(name);
    if (!d) {
      if (!o?.create) throw new DOMException('fehlt', 'NotFoundError');
      d = new FakeDir();
      this.dirs.set(name, d);
    }
    return d;
  }
  async getFileHandle(name: string, o?: { create?: boolean }): Promise<FileLike> {
    if (!this.files.has(name)) {
      if (!o?.create) throw new DOMException('fehlt', 'NotFoundError');
      this.files.set(name, new Uint8Array());
    }
    const files = this.files;
    return {
      async getFile() {
        const b = files.get(name)!;
        return { arrayBuffer: async () => b.slice().buffer, text: async () => new TextDecoder().decode(b) };
      },
      async createWritable() {
        let buf = new Uint8Array();
        return {
          async write(d: BufferSource | string) {
            buf = typeof d === 'string' ? new TextEncoder().encode(d) : new Uint8Array(d as ArrayBuffer);
          },
          async close() {
            files.set(name, buf);
          },
        };
      },
    };
  }
  async removeEntry(name: string) {
    if (!this.files.delete(name) && !this.dirs.delete(name)) throw new DOMException('fehlt', 'NotFoundError');
  }
}

describe('SessionStore', () => {
  it('speichert, listet (neueste zuerst), benennt um und löscht', async () => {
    const store = new SessionStore(new MemoryKV());
    const a = newSessionState('testmodell');
    a.title = 'Rechnungen auswerten';
    a.messages.push({ role: 'user', content: 'Erstelle eine Übersicht der Rechnungen' });
    a.updated = 1000;
    const b = newSessionState('testmodell');
    b.title = 'Protokoll';
    b.messages.push({ role: 'user', content: 'Protokoll schreiben' });
    b.updated = 2000;
    await store.save({ state: a, tools: {}, folders: [{ id: 'f1', name: 'Buchhaltung', kind: 'native' }] });
    await store.save({ state: b, tools: {}, folders: [] });
    let list = await store.list();
    expect(list.map((m) => m.title)).toEqual(['Protokoll', 'Rechnungen auswerten']);
    expect(list[1]!.preview).toContain('Übersicht');
    list = await store.rename(a.id, 'Rechnungen 2026');
    expect(list.find((m) => m.id === a.id)!.title).toBe('Rechnungen 2026');
    expect((await store.get(a.id))!.state.title).toBe('Rechnungen 2026');
    list = await store.delete(b.id);
    expect(list.map((m) => m.id)).toEqual([a.id]);
    expect(await store.get(b.id)).toBeUndefined();
  });

  it('parallele Speichervorgänge verlieren keine Einträge', async () => {
    const store = new SessionStore(new MemoryKV());
    const states = Array.from({ length: 5 }, (_, i) => {
      const s = newSessionState('m');
      s.messages.push({ role: 'user', content: `Nr. ${i}` });
      return s;
    });
    await Promise.all(states.map((state) => store.save({ state, tools: {}, folders: [] })));
    expect((await store.list()).length).toBe(5);
  });

  it('Suche in Titel, Vorschau und Ordnern', () => {
    const list = [
      { id: '1', title: 'Angebot Müller', created: 0, updated: 0, folders: [{ id: 'x', name: 'Vertrieb', kind: 'native' as const }], messageCount: 2 },
      { id: '2', title: 'Urlaubsplanung', created: 0, updated: 0, folders: [], preview: 'Bitte Liste erstellen', messageCount: 2 },
    ];
    expect(filterSessions(list, 'müller').map((m) => m.id)).toEqual(['1']);
    expect(filterSessions(list, 'vertrieb angebot').map((m) => m.id)).toEqual(['1']);
    expect(filterSessions(list, 'liste').map((m) => m.id)).toEqual(['2']);
    expect(filterSessions(list, '  ')).toHaveLength(2);
  });

  it('kürzt große Werkzeuganzeigen für die Ablage', () => {
    const big = 'x'.repeat(400_000);
    const slim = slimToolEntry({ id: 'c', result: { ok: true, content: big, durationMs: 1, display: { type: 'diff', path: 'a', before: big, after: big } } });
    expect(slim.result!.content.length).toBeLessThan(25_000);
    expect((slim.result!.display as { before: string }).before.length).toBeLessThan(310_000);
  });

  it('löscht abgelaufene Sitzungen, behält aber angeheftete und die aktive Sitzung', async () => {
    const store = new SessionStore(new MemoryKV());
    const now = Date.now();
    const day = 86_400_000;
    const make = (title: string, ageDays: number) => {
      const s = newSessionState('m');
      s.title = title;
      s.updated = now - ageDays * day;
      s.messages.push({ role: 'user', content: title });
      return s;
    };
    const alt = make('Alt', 45);
    const angeheftet = make('Wichtig', 60);
    const aktiv = make('Aktiv', 90);
    const frisch = make('Frisch', 5);
    for (const state of [alt, angeheftet, aktiv, frisch]) await store.save({ state, tools: {}, folders: [] });
    await store.updateMeta(angeheftet.id, { pinned: true });

    const { deleted, sessions } = await store.pruneOlderThan(30, aktiv.id, now);
    expect(deleted).toEqual([alt.id]);
    expect(sessions.map((s) => s.id).sort()).toEqual([angeheftet.id, aktiv.id, frisch.id].sort());
    expect(await store.get(alt.id)).toBeUndefined();
    expect(await store.get(angeheftet.id)).toBeTruthy();
  });
});

describe('OpfsCheckpointStore', () => {
  it('legt Sicherungen und Einträge pro Sitzung ab', async () => {
    const root = new FakeDir();
    const store = new OpfsCheckpointStore(async () => root, 's1');
    await store.put({ id: 'a', turn: 0, time: 1, kind: 'content', path: 'x.txt', existed: true, backedUp: true }, new TextEncoder().encode('alt'));
    await store.put({ id: 'b', turn: 1, time: 2, kind: 'content', path: 'neu.txt', existed: false, backedUp: true }, null);
    await store.put({ id: 'c', turn: 1, time: 3, kind: 'move', from: 'y', to: 'z' }, null);
    expect((await store.list()).map((e) => e.id)).toEqual(['a', 'b', 'c']);
    expect(new TextDecoder().decode((await store.get('a'))!)).toBe('alt');
    expect(await store.get('b')).toBeNull();

    // neu geöffnet (z. B. nach dem Neuladen der Seite) liest aus OPFS
    const again = new OpfsCheckpointStore(async () => root, 's1');
    expect((await again.list()).length).toBe(3);

    await again.deleteFrom(1);
    expect((await again.list()).map((e) => e.id)).toEqual(['a']);
    await again.destroy();
    expect(root.dirs.get('checkpoints')!.dirs.has('s1')).toBe(false);
  });
});

describe('IdbTextCache', () => {
  it('liefert gespeicherte Dokumente und verdrängt die ältesten', async () => {
    const kv = new MemoryKV();
    const cache = new IdbTextCache(kv, { maxEntries: 2 });
    await cache.set('a', { kind: 'pdf', text: 'A' });
    await new Promise((r) => setTimeout(r, 2));
    await cache.set('b', { kind: 'pdf', text: 'B' });
    await new Promise((r) => setTimeout(r, 2));
    expect((await cache.get('a'))?.text).toBe('A'); // a wird dadurch frisch
    await new Promise((r) => setTimeout(r, 2));
    await cache.set('c', { kind: 'pdf', text: 'C' });
    expect(await cache.get('b')).toBeUndefined();
    expect((await cache.get('a'))?.text).toBe('A');
    expect(await cache.size()).toBe(2);
    // Index überlebt einen Neustart
    expect(await new IdbTextCache(kv, { maxEntries: 2 }).size()).toBe(2);
  });

  it('trennt Arbeitsordner über den Bereich', async () => {
    const kv = new MemoryKV();
    let scope = 'ordner-1';
    const cache = new IdbTextCache(kv, { scope: () => scope });
    await cache.set('bericht.pdf|10|1', { kind: 'pdf', text: 'eins' });
    scope = 'ordner-2';
    expect(await cache.get('bericht.pdf|10|1')).toBeUndefined();
  });
});

describe('IdbVectorStore', () => {
  it('speichert je Arbeitsbereich und Datei', async () => {
    const kv = new MemoryKV();
    let ws = 'f1';
    const store = new IdbVectorStore(kv, () => ws);
    await store.putMany([
      { id: 'a.txt#0', path: 'a.txt', chunk: 0, text: 'x', version: '1', vector: [1, 0] },
      { id: 'a.txt#1', path: 'a.txt', chunk: 1, text: 'y', version: '1', vector: [0, 1] },
      { id: 'b.txt#0', path: 'b.txt', chunk: 0, text: 'z', version: '1', vector: [1, 1] },
    ]);
    expect((await store.all()).length).toBe(3);
    await store.deleteByPath('a.txt');
    expect((await store.all()).map((e) => e.id)).toEqual(['b.txt#0']);
    ws = 'f2';
    expect(await store.all()).toEqual([]);
    await store.putMany([{ id: 'c#0', path: 'c', chunk: 0, text: '', version: '1', vector: [] }]);
    await store.clear();
    expect(await store.all()).toEqual([]);
    ws = 'f1';
    expect((await store.all()).length).toBe(1);
  });
});

describe('Einstellungen', () => {
  it('ersetzt ungültige Werte und normalisiert Skill-Namen', () => {
    const s = sanitizeSettings({ theme: 'lila' as never, defaultMode: 'plan', personalSkills: [{ name: 'Angebot prüfen', description: 'x', content: 'y', source: 'company' }] });
    expect(s.theme).toBe('system');
    expect(s.defaultMode).toBe('ask');
    expect(s.personalSkills[0]).toMatchObject({ name: 'angebot-pruefen', source: 'personal' });
    expect(skillName('  Größe & Maße ')).toBe('groesse-masse');
  });

  it('gleicht Anweisungen und Skills mit dem Gateway ab, Rückfall lokal', async () => {
    const remote = new Map<string, unknown>();
    let online = true;
    const api = {
      async getUserData<T>(key: string) {
        if (!online) throw new Error('offline');
        return { value: (remote.get(key) ?? null) as T | null };
      },
      async putUserData(key: string, value: unknown) {
        if (!online) throw new Error('offline');
        remote.set(key, value);
        return { ok: true as const };
      },
    };
    const kv = new MemoryKV();
    const store = new SettingsStore(kv, api);
    expect(await store.save({ ...DEFAULT_SETTINGS, personalInstructions: 'Immer netto.' })).toBe(true);
    expect(remote.get('personal-instructions')).toBe('Immer netto.');

    remote.set('personal-instructions', 'Vom anderen Rechner');
    const { settings, remoteOk } = await new SettingsStore(kv, api).load();
    expect(remoteOk).toBe(true);
    expect(settings.personalInstructions).toBe('Vom anderen Rechner');

    online = false;
    const offline = await new SettingsStore(kv, api).load();
    expect(offline.remoteOk).toBe(false);
    expect(offline.settings.personalInstructions).toBe('Vom anderen Rechner');
    expect(await store.save({ ...offline.settings, theme: 'dark' }, offline.settings)).toBe(true); // nur lokal, nichts Entferntes geändert
    expect(await store.save({ ...offline.settings, personalInstructions: 'neu' }, offline.settings)).toBe(false);
    expect((await store.loadLocal()).personalInstructions).toBe('neu');
  });
});

describe('Rundgang-Merker auf dem Gateway', () => {
  function gateway() {
    const remote = new Map<string, unknown>();
    const net = { online: true };
    const api = {
      async getUserData<T>(key: string) {
        if (!net.online) throw new Error('offline');
        return { value: (remote.get(key) ?? null) as T | null };
      },
      async putUserData(key: string, value: unknown) {
        if (!net.online) throw new Error('offline');
        remote.set(key, value);
        return { ok: true as const };
      },
    };
    return { remote, net, api };
  }

  it('wandert auf einen zweiten Rechner, ohne andere persönliche Daten zu schreiben', async () => {
    const { remote, api } = gateway();
    const first = new SettingsStore(new MemoryKV(), api);
    expect(await first.save({ ...DEFAULT_SETTINGS, onboardingDone: true }, DEFAULT_SETTINGS)).toBe(true);
    expect([...remote]).toEqual([['onboarding', true]]);

    const second = await new SettingsStore(new MemoryKV(), api).load();
    expect(second.settings.onboardingDone).toBe(true);
  });

  it('meldet bei ausgefallenem Gateway keinen Erfolg und holt das Speichern beim nächsten Laden nach', async () => {
    const { remote, net, api } = gateway();
    const kv = new MemoryKV();
    const store = new SettingsStore(kv, api);
    net.online = false;
    expect(await store.save({ ...DEFAULT_SETTINGS, onboardingDone: true }, DEFAULT_SETTINGS)).toBe(false);
    expect((await store.loadLocal()).onboardingDone).toBe(true);

    net.online = true;
    const loaded = await store.load();
    expect(loaded).toMatchObject({ remoteOk: true, settings: { onboardingDone: true } });
    expect(remote.get('onboarding')).toBe(true);
  });

  it('speichert nichts, solange der Rundgang nicht beantwortet ist', async () => {
    const { remote, api } = gateway();
    const store = new SettingsStore(new MemoryKV(), api);
    await store.save(DEFAULT_SETTINGS);
    await store.load();
    expect(remote.has('onboarding')).toBe(false);
  });
});

describe('Zuletzt genutzte Ordner', () => {
  const handle = (name: string, same: (o: unknown) => boolean = () => false) => ({ name, kind: 'directory', isSameEntry: async (o: unknown) => same(o) }) as unknown as FileSystemDirectoryHandle;

  /** Handles lassen sich nicht strukturiert klonen (IndexedDB kann es) – hier ohne Klonen */
  class RefKV extends MemoryKV {
    override async get<T>(key: string) {
      return this.map.get(key) as T | undefined;
    }
    override async set(key: string, value: unknown) {
      this.map.set(key, value);
    }
  }

  it('merkt Ordner, erkennt denselben Ordner wieder und begrenzt die Liste', async () => {
    const store = new RecentFolderStore(new RefKV(), 3);
    const h1 = handle('Projekte');
    const e1 = await store.remember(h1, 1);
    // derselbe Ordner, neu ausgewählt: isSameEntry des gespeicherten Handles meldet Gleichheit
    (h1 as unknown as { isSameEntry: () => Promise<boolean> }).isSameEntry = async () => true;
    const e1b = await store.remember(handle('Projekte'), 2);
    expect(e1b.id).toBe(e1.id);
    expect((await store.list()).length).toBe(1);
    await store.remember(handle('A'), 3);
    await store.remember(handle('B'), 4);
    await store.remember(handle('C'), 5);
    const list = await store.list();
    expect(list.map((f) => f.name)).toEqual(['C', 'B', 'A']);
    await store.touch(list[2]!.id, 10);
    expect((await store.list())[0]!.name).toBe('A');
    await store.forget(list[0]!.id);
    expect((await store.list()).length).toBe(2);
  });

  it('relative Zeitangaben', () => {
    const now = Date.UTC(2026, 10, 11, 12);
    expect(relativeTime(now - 20_000, now)).toBe('gerade eben');
    expect(relativeTime(now - 5 * 60_000, now)).toBe('vor 5 Minuten');
    expect(relativeTime(now - 2 * 86_400_000, now)).toBe('vor 2 Tagen');
    expect(relativeTime(now - 86_400_000, now)).toBe('gestern');
  });
});

describe('Speicher je Nutzer', () => {
  /** Wie die Datenbank: Wer zuerst kommt, dem gehört der Altbestand */
  const claims = () => {
    let owner: string | undefined;
    return async (tag: string) => (owner ??= tag);
  };

  it('gibt den Altbestand genau dem ersten Nutzer, alle anderen bekommen eigene Namen', async () => {
    const claim = claims();
    const a = await userStorage('anna', claim);
    const b = await userStorage('ben', claim);
    expect([a.db(DB.sessions), a.folder]).toEqual([DB.sessions, '']);
    expect(b.db(DB.sessions)).toBe(`${DB.sessions}-${await userTag('ben')}`);
    expect(b.folder).toBe(`nutzer-${await userTag('ben')}`);
    // Beim nächsten Start bleibt es dabei
    expect((await userStorage('anna', claim)).db(DB.folders)).toBe(DB.folders);
    expect((await userStorage('ben', claim)).db(DB.folders)).not.toBe(DB.folders);
    expect(await userTag('anna')).toMatch(/^[0-9a-f]{16}$/);
  });

  it('trennt die Sicherungen im OPFS', async () => {
    const root = new FakeDir();
    const claim = claims();
    for (const id of ['anna', 'ben']) {
      const { folder } = await userStorage(id, claim);
      const store = new OpfsCheckpointStore(userRoot(async () => root, folder), 's1');
      await store.put({ id: 'c1', turn: 0, path: `${id}.txt`, action: 'create', time: 1 } as never, null);
    }
    const paths = async (folder: string) => (await new OpfsCheckpointStore(userRoot(async () => root, folder), 's1').list()).map((e) => ('path' in e ? e.path : ''));
    expect(await paths('')).toEqual(['anna.txt']);
    expect(await paths(`nutzer-${await userTag('ben')}`)).toEqual(['ben.txt']);
  });

  it('hält Zugriffe zurück, bis die Datenbank feststeht', async () => {
    const kv = new MemoryKV();
    let ready!: (v: MemoryKV) => void;
    const lazy = lazyKV(new Promise((r) => (ready = r)));
    const write = lazy.set('k', 1);
    expect(kv.map.size).toBe(0);
    ready(kv);
    await write;
    expect(await lazy.get('k')).toBe(1);
  });

  it('öffnet in der Oberfläche erst nach der Anmeldung, und zwar die Datenbanken dieses Nutzers', async () => {
    vi.stubGlobal('location', { search: '', hash: '', pathname: '/' });
    vi.stubGlobal('document', new EventTarget());
    try {
      opened.length = 0;
      const app = new AppController();
      expect(opened).toEqual([]);
      const user = { id: 'ben', name: 'Ben', roles: [] };
      vi.spyOn(app.gateway, 'me').mockResolvedValue(user);
      vi.spyOn(app.gateway, 'config').mockResolvedValue({ user } as never);
      vi.spyOn(app.gateway, 'getUserData').mockResolvedValue({ value: null });
      // Ohne Worker endet der Start danach mit einem Fehler; die Datenbanken sind dann schon offen
      await app.boot().catch(() => undefined);
      // Ohne IndexedDB lässt sich nichts beanspruchen: nie die alten Namen
      const tag = await userTag('ben');
      expect([...opened].sort()).toEqual([DB.folders, DB.schedules, DB.settings].map((n) => `${n}-${tag}`).sort());
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('lädt den Tab neu, wenn sich im selben Browser jemand anderes angemeldet hat, sonst nicht', async () => {
    const reload = vi.fn();
    const page = new EventTarget();
    vi.stubGlobal('location', { search: '', hash: '', pathname: '/', reload });
    vi.stubGlobal('document', page);
    try {
      const app = new AppController();
      const anna = { id: 'anna', name: 'Anna', roles: [] };
      const me = vi.spyOn(app.gateway, 'me').mockResolvedValue(anna);
      vi.spyOn(app.gateway, 'config').mockResolvedValue({ user: anna } as never);
      vi.spyOn(app.gateway, 'getUserData').mockResolvedValue({ value: null });
      await app.boot().catch(() => undefined);
      const look = async () => {
        const n = me.mock.calls.length;
        page.dispatchEvent(new Event('visibilitychange'));
        await vi.waitFor(() => expect(me.mock.calls.length).toBeGreaterThan(n));
        await new Promise((r) => setTimeout(r, 0));
      };
      await look();
      // Abgemeldet oder Server weg: Offenes nicht verlieren
      me.mockResolvedValue(null);
      await look();
      me.mockRejectedValue(new Error('offline'));
      await look();
      expect(reload).not.toHaveBeenCalled();
      me.mockResolvedValue({ id: 'bernd', name: 'Bernd', roles: [] });
      await look();
      expect(reload).toHaveBeenCalledTimes(1);
      expect(app.state.phase).toBe('booting');
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
