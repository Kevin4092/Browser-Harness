/** Datenbankschicht: Unteilbarkeit, Migration, Übernahme, Verbindungsabbruch, Suche mit Sonderzeichen. */
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { inspect } from 'node:util';
import { GatewayClient } from '@bh/model-client';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { GATEWAY_DIR, resolveConfig } from '../src/config.js';
import { kvGet, kvSet, openDb, recordEvent, recordUsage, tokensUsedToday } from '../src/db.js';
import { platzhalter } from '../src/db-postgres.js';
import { TABELLEN, umziehen } from '../src/db-umzug.js';
import { BASE, makeApp, post, TEST_DB, testSchema } from './helpers.js';

const temp: string[] = [];
const tempDir = () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), 'bh-db-'));
  temp.push(d);
  return d;
};
afterAll(() => temp.forEach((d) => fs.rmSync(d, { recursive: true, force: true })));

const client = (m: ReturnType<typeof makeApp>) => new GatewayClient({ baseUrl: BASE, fetchImpl: m.fetchImpl });
const send = (m: ReturnType<typeof makeApp>, method: string, url: string, body?: unknown) =>
  m.app.request(`${BASE}${url}`, { method, headers: { 'Content-Type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });

/** Zwei Apps auf denselben Daten: bei PostgreSQL wie zwei Instanzen, bei SQLite gibt es nur eine. */
function instanzen(raw: Record<string, any> = {}) {
  if (!TEST_DB) {
    const a = makeApp(raw);
    return [a, a] as const;
  }
  const dataDir = tempDir();
  return [makeApp({ ...raw, dataDir }), makeApp({ ...raw, dataDir })] as const;
}

describe('Konfiguration der Datenbank', () => {
  const cfg = (raw: Record<string, any>, env: Record<string, string> = {}) => resolveConfig(raw, GATEWAY_DIR, env);

  it('ohne Angabe SQLite; BH_DATABASE_URL geht vor der Datei', () => {
    expect(cfg({}).database).toBeUndefined();
    expect(cfg({}, { BH_DATABASE_URL: 'postgres://u:p@db.firma.example/bh' }).database).toMatchObject({ url: 'postgres://u:p@db.firma.example/bh', poolMax: 10 });
    expect(cfg({ database: { url: '${DB}' } }, { DB: 'postgresql://db.firma.example/bh' }).database?.url).toBe('postgresql://db.firma.example/bh');
  });

  it('leer oder falsch: Abbruch, ohne den Wert zu nennen', () => {
    expect(() => cfg({ database: { url: '${FEHLT}' } })).toThrow(/leer/);
    for (const url of ['mysql://u:geheim123@db/bh', 'postgres://u:geheim123@[kaputt']) {
      let message = '';
      try {
        cfg({}, { BH_DATABASE_URL: url });
      } catch (e) {
        message = inspect(e);
      }
      expect(message).toContain('postgres://');
      expect(message).not.toContain('geheim123');
    }
  });

  it('setzt Platzhalter außerhalb von Zeichenketten um', () => {
    expect(platzhalter("SELECT '?' AS a WHERE x = ? AND y = ?")).toBe("SELECT '?' AS a WHERE x = $1 AND y = $2");
  });
});

describe('Transaktionen', () => {
  it('fremde Zugriffe geraten nicht in eine offene Transaktion', async () => {
    const { ctx } = makeApp();
    let weiter!: () => void;
    const pause = new Promise<void>((r) => (weiter = r));
    const tx = ctx.db.tx(async (t) => {
      await kvSet(t, 'drinnen', 1);
      await pause;
      throw new Error('zurückrollen');
    });
    const draussen = kvSet(ctx.db, 'draussen', 2);
    setTimeout(weiter, 50);
    await expect(tx).rejects.toThrow('zurückrollen');
    await draussen;
    expect(await kvGet(ctx.db, 'drinnen')).toBeUndefined();
    expect(await kvGet(ctx.db, 'draussen')).toBe(2);
  });

  it('gleichzeitige Transaktionen mit gleicher Sperre zählen richtig', async () => {
    const [a, b] = instanzen();
    await kvSet(a.ctx.db, 'zaehler', 0);
    await Promise.all(
      Array.from({ length: 30 }, (_, i) =>
        (i % 2 ? a : b).ctx.db.tx(async (t) => {
          const n = (await kvGet<number>(t, 'zaehler'))!;
          await kvSet(t, 'zaehler', n + 1);
        }, 'zaehler'),
      ),
    );
    expect(await kvGet(a.ctx.db, 'zaehler')).toBe(30);
  });

  it('Verbrauch und Ereignisse gehen bei gleichzeitigem Zählen nicht verloren', async () => {
    const [a, b] = instanzen();
    await Promise.all(
      Array.from({ length: 40 }, (_, i) => {
        const db = (i % 2 ? a : b).ctx.db;
        return Promise.all([recordUsage(db, { userId: 'anna', department: '', model: 'm', promptTokens: 3, completionTokens: 2 }), recordEvent(db, { type: 't', tool: 'x', durationMs: 1 })]);
      }),
    );
    expect(await tokensUsedToday(a.ctx.db, 'anna')).toBe(200);
    expect(await a.ctx.db.get('SELECT count, total_ms FROM events_daily')).toMatchObject({ count: 40, total_ms: 40 });
  });
});

describe('Gleichzeitige Anfragen', () => {
  it('höchstens 200 Schlüssel je Nutzer', async () => {
    const [a, b] = instanzen();
    const res = await Promise.all(Array.from({ length: 215 }, (_, i) => send(i % 2 ? a : b, 'PUT', `/api/user-data/k${i}`, { value: i })));
    expect(res.filter((r) => r.status === 200)).toHaveLength(200);
    expect(res.filter((r) => r.status === 413)).toHaveLength(15);
  });

  it('höchstens 100 Assistenten und 100 Sammlungen je Nutzer', async () => {
    const [a, b] = instanzen();
    for (const [url, body] of [
      ['/api/assistants', { name: 'A', systemPrompt: 'x' }],
      ['/api/knowledge', { name: 'K', visibility: 'private' }],
    ] as const) {
      const res = await Promise.all(Array.from({ length: 108 }, (_, i) => send(i % 2 ? a : b, 'POST', url, body)));
      expect(res.filter((r) => r.status === 201), url).toHaveLength(100);
      expect(res.filter((r) => r.status === 413), url).toHaveLength(8);
    }
  });

  it('Änderungen an einer Sammlung überschreiben sich nicht gegenseitig', async () => {
    const [a, b] = instanzen();
    const kb = await client(a).createKnowledgeBase({ name: 'Alt', visibility: 'private' });
    await Promise.all([send(a, 'PATCH', `/api/knowledge/${kb.id}`, { name: 'Neu' }), send(b, 'PATCH', `/api/knowledge/${kb.id}`, { description: 'Beschrieben' })]);
    expect((await client(a).knowledgeBases()).bases[0]).toMatchObject({ name: 'Neu', description: 'Beschrieben' });
  });

  it('Löschen einer Sammlung lässt keine verwaisten Einträge zurück', async () => {
    const [a, b] = instanzen();
    const kb = await client(a).createKnowledgeBase({ name: 'K', visibility: 'private' });
    await Promise.all([
      ...Array.from({ length: 10 }, (_, i) => send(a, 'POST', `/api/knowledge/${kb.id}/entries`, { title: `E${i}`, content: 'x' })),
      send(b, 'DELETE', `/api/knowledge/${kb.id}`),
      ...Array.from({ length: 10 }, (_, i) => send(b, 'POST', `/api/knowledge/${kb.id}/entries`, { title: `F${i}`, content: 'x' })),
    ]);
    for (const table of ['kb', 'kb_entries', 'kb_fts', 'kb_members']) expect((await a.ctx.db.get(`SELECT COUNT(*) AS n FROM ${table}`))!.n, table).toBe(0);
  });

  it('gleichzeitige Vorlagen-Uploads: ein Eintrag je Name, genau eine Standardvorlage', async () => {
    const [a, b] = instanzen();
    const { default: JSZip } = await import('jszip');
    const zip = new JSZip();
    zip.file('[Content_Types].xml', '<Types/>');
    zip.file('word/document.xml', '<w/>');
    const bytes = await zip.generateAsync({ type: 'uint8array' });
    const upload = (m: typeof a, name: string) => m.app.request(`${BASE}/api/admin/templates?name=${name}.docx`, { method: 'POST', body: bytes as Uint8Array<ArrayBuffer> });
    const res = await Promise.all(['Brief', 'Brief', 'Brief', 'Angebot', 'Angebot'].map((n, i) => upload(i % 2 ? a : b, n)));
    expect(res.map((r) => r.status).sort()).toEqual([200, 200, 200, 201, 201]);
    const rows = await a.ctx.db.all<{ standard: number }>('SELECT standard FROM office_templates');
    expect(rows).toHaveLength(2);
    expect(rows.filter((r) => r.standard)).toHaveLength(1);
    const id = (await a.ctx.db.get<{ id: string }>("SELECT id FROM office_templates WHERE name = 'Brief'"))!.id;
    expect(new Uint8Array(await (await b.app.request(`${BASE}/api/templates/${id}/file`)).arrayBuffer())).toEqual(bytes);
  });

  it('Gesamtgrenze der Rückmeldungsfälle hält auch bei gleichzeitigem Einreichen', async () => {
    const [a, b] = instanzen({ feedback: { casesEnabled: true } });
    await a.ctx.db.tx(async (t) => {
      for (let i = 0; i < 4_998; i++) await t.run("INSERT INTO feedback_cases(id,day,model,rating,question,answer) VALUES(?,'2026-01-01','m','up','F','A')", `c${i}`);
    });
    const res = await Promise.all(Array.from({ length: 8 }, (_, i) => post((i % 2 ? a : b).app, '/api/feedback', { rating: 'up', model: 'testmodell', case: { question: 'F', answer: 'A' } })));
    expect(res.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect((await a.ctx.db.get('SELECT COUNT(*) AS n FROM feedback_cases'))!.n).toBe(5_000);
    expect((await a.ctx.db.get('SELECT SUM(count) AS n FROM feedback_daily'))!.n).toBe(8);
  });
});

describe('Suche mit Umlauten und Sonderzeichen', () => {
  it('findet in beiden Datenbanken dasselbe und nimmt Suchsyntax als Text', async () => {
    const m = makeApp();
    const anna = client(m);
    const kb = await anna.createKnowledgeBase({ name: 'K', visibility: 'private' });
    const save = async (title: string, content: string, tags: string[] = []) => (await anna.saveKnowledgeEntry(kb.id, { title, content, tags })).id;
    const strasse = await save('Straßenärger', 'Über die Öffnungszeiten im Café.', ['Änderung']);
    const mail = await save('Kontakt', 'Schreib an info@firma.example oder siehe https://wiki.firma.example/a_b, Version 3.5, E-Mail-Konto.');
    const null0 = await save('Steuer\u0000zeichen', "O'Brien; DROP TABLE kb; -- 100 % \\ Rabatt");
    const find = async (q: string) => (await anna.searchKnowledge(q)).results.map((r) => r.entryId);
    for (const q of ['straße', 'STRASSE', 'strassen', 'Straßenärger', 'oeffnung', 'ÜBER', 'cafe', 'aenderung']) expect(await find(q), q).toContain(strasse);
    for (const q of ['info@firma.example', 'wiki', 'mail konto', '3.5 version']) expect(await find(q), q).toEqual([mail]);
    for (const q of ["O'Brien", 'drop table', '"rabatt" OR *', 'rabatt:* & !x | (', '100 %']) expect(await find(q), q).toEqual([null0]);
    for (const q of ['%%', "'; --", '__']) expect((await send(m, 'POST', '/api/knowledge/search', { query: q })).status, q).toBeLessThan(500);
    // Titel zählt mehr als Inhalt
    const titel = await save('Kantine', 'Speisen.');
    await save('Sonstiges', 'Die Kantine hat mittags offen.');
    expect((await find('Kantine'))[0]).toBe(titel);
  });
});

describe('Schema', () => {
  it('eine bestehende SQLite-Datei ohne Versionsstand bleibt erhalten', async () => {
    const dir = tempDir();
    const alt = new DatabaseSync(path.join(dir, 'gateway.db'));
    alt.exec("CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL); INSERT INTO kv VALUES('announcements','[1]',1)");
    alt.close();
    const db = openDb(dir);
    expect(await kvGet(db, 'announcements')).toEqual([1]);
    expect(await db.get('PRAGMA user_version')).toEqual({ user_version: 1 });
    await db.close();
    const nochmal = openDb(dir);
    expect(await kvGet(nochmal, 'announcements')).toEqual([1]);
    await nochmal.close();
  });
});

/** Kleiner TCP-Weiterleiter, um Verbindungen zur Datenbank zu kappen. */
async function weiterleiter(url: string) {
  const ziel = new URL(url);
  const offen = new Set<net.Socket>();
  let an = true;
  const server = net.createServer((c) => {
    if (!an) return void c.destroy();
    const s = net.connect(Number(ziel.port || 5432), ziel.hostname);
    for (const x of [c, s]) {
      offen.add(x);
      x.on('error', () => {});
      x.on('close', () => {
        offen.delete(x);
        c.destroy();
        s.destroy();
      });
    }
    c.pipe(s).pipe(c);
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const eigene = new URL(url);
  eigene.hostname = '127.0.0.1';
  eigene.port = String((server.address() as net.AddressInfo).port);
  const kappen = () => offen.forEach((x) => x.destroy());
  return {
    url: eigene.toString(),
    kappen,
    ausfall(weg: boolean) {
      an = !weg;
      if (weg) kappen();
    },
    close: () => (kappen(), server.close()),
  };
}

describe.skipIf(!TEST_DB)('PostgreSQL', () => {
  const options = () => ({ url: TEST_DB!, schema: testSchema(), poolMax: 3 });

  it('gleichzeitig startende Instanzen migrieren nur einmal', async () => {
    const o = options();
    const dbs = Array.from({ length: 4 }, () => openDb(':memory:', o));
    await Promise.all(dbs.map((d) => d.bereit()));
    expect(await dbs[0]!.all('SELECT version FROM schema_version')).toEqual([{ version: 1 }]);
    await Promise.all(dbs.map((d) => d.close()));
  });

  it('übernimmt eine gateway.db vollständig, liest sie nur und bricht bei vollem Ziel ab', async () => {
    const dir = tempDir();
    const quelle = makeApp({ dataDir: dir, database: undefined, feedback: { casesEnabled: true } });
    const anna = client(quelle);
    const kb = await anna.createKnowledgeBase({ name: 'Übergaben', visibility: 'company' });
    const entry = await anna.saveKnowledgeEntry(kb.id, { title: 'Schlüssel', content: 'Der Schlüssel liegt beim Empfang.' });
    await send(quelle, 'PUT', '/api/user-data/memory', { value: { notiz: 'Grüße' } });
    await post(quelle.app, '/api/assistants', { name: 'Helfer', systemPrompt: 'Hilf.' });
    for (const question of ['erste', 'zweite']) await post(quelle.app, '/api/feedback', { rating: 'up', model: 'testmodell', case: { question, answer: 'A' } });
    await quelle.ctx.db.run('INSERT INTO office_templates(id,name,kind,ext,size,data,updated) VALUES(?,?,?,?,?,?,?)', 'v1', 'Brief', 'docx', 'docx', 3, new Uint8Array([0, 255, 7]), Date.now());
    await quelle.ctx.db.run('INSERT INTO kb_chunks(entry_id,base_id,idx,start,len,vec) VALUES(?,?,0,0,4,?)', entry.id, kb.id, Buffer.from(new Float32Array([1, 0]).buffer));
    await quelle.ctx.db.close();
    const file = path.join(dir, 'gateway.db');
    const hash = () => crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    const vorher = hash();

    const o = options();
    const ziel = openDb(':memory:', o);
    const zeilen = await umziehen(file, ziel);
    expect(hash()).toBe(vorher);
    expect(Object.keys(zeilen)).toEqual(TABELLEN);
    expect(zeilen).toMatchObject({ kb: 1, kb_entries: 1, kb_chunks: 1, user_data: 1, assistants: 1, feedback_cases: 2, office_templates: 1, users_dir: 1 });

    const neu = makeApp({ database: o, feedback: { casesEnabled: true } });
    expect((await client(neu).searchKnowledge('schluessel')).results[0]!.title).toBe('Schlüssel');
    expect(await (await send(neu, 'GET', '/api/user-data/memory')).json()).toEqual({ value: { notiz: 'Grüße' } });
    expect((await (await send(neu, 'GET', '/api/admin/feedback/cases')).json()).cases.map((c: any) => c.question)).toEqual(['zweite', 'erste']);
    expect([...new Uint8Array((await ziel.get<{ data: Uint8Array }>('SELECT data FROM office_templates'))!.data)]).toEqual([0, 255, 7]);

    await expect(umziehen(file, ziel)).rejects.toThrow(/nicht leer/);
    expect((await ziel.get('SELECT COUNT(*) AS n FROM kb'))!.n).toBe(1);
    await ziel.close();
  });

  it('übersteht getrennte Verbindungen und meldet einen Ausfall verständlich', async () => {
    const proxy = await weiterleiter(TEST_DB!);
    const fehler = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const m = makeApp({ database: { url: proxy.url, schema: testSchema(), poolMax: 2 } });
      const health = () => m.app.request(`${BASE}/healthz`);
      expect((await health()).status).toBe(200);
      await kvSet(m.ctx.db, 'a', 1);

      proxy.kappen();
      await new Promise((r) => setTimeout(r, 100));
      expect(await kvGet(m.ctx.db, 'a')).toBe(1);

      proxy.ausfall(true);
      const down = await health();
      expect(down.status).toBe(503);
      expect(await down.json()).toMatchObject({ status: 'fehler', meldung: 'Datenbank nicht erreichbar' });
      const res = await send(m, 'GET', '/api/user-data/a');
      expect(res.status).toBe(500);

      proxy.ausfall(false);
      expect((await health()).status).toBe(200);
      expect(await kvGet(m.ctx.db, 'a')).toBe(1);

      // Abbruch mitten in einer Transaktion: nichts bleibt halb gespeichert
      await expect(
        m.ctx.db.tx(async (t) => {
          await kvSet(t, 'halb', 1);
          proxy.kappen();
          await new Promise((r) => setTimeout(r, 100));
          await kvSet(t, 'halb2', 1);
        }),
      ).rejects.toThrow(/Verbindung|Datenbankfehler/);
      expect(await kvGet(m.ctx.db, 'halb')).toBeUndefined();
    } finally {
      fehler.mockRestore();
      proxy.close();
    }
  });

  it('Fehlermeldungen nennen weder Adresse noch Passwort', async () => {
    const url = new URL(TEST_DB!);
    url.password = 'ganzGeheim42';
    const unbekannt = 'postgres://wer:ganzGeheim42@datenbank.invalid:5432/bh';
    const zu = 'postgres://wer:ganzGeheim42@127.0.0.1:1/bh';
    for (const u of [url.toString(), unbekannt, zu]) {
      const db = openDb(':memory:', { url: u, poolMax: 2 });
      const e = await db.bereit().then(
        () => null,
        (err: Error) => err,
      );
      expect(e, u).not.toBeNull();
      expect(inspect(e)).not.toMatch(/ganzGeheim42|datenbank\.invalid|127\.0\.0\.1/);
      await db.close();
    }
  });

  it('liefert Zähler und Summen als Zahlen wie SQLite', async () => {
    const db = openDb(':memory:', options());
    expect(await db.get('SELECT COUNT(*) AS n, SUM(2) AS s FROM (SELECT 1) AS x')).toEqual({ n: 1, s: 2 });
    await db.close();
  });
});
