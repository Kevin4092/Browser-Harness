import { Hono } from 'hono';
import { describe, expect, it } from 'vitest';
import type { AppEnv } from '../src/context.js';
import { dayKey, type Db } from '../src/db.js';
import { FEEDBACK_LIMITS, feedbackAdminRoutes, purgeFeedbackCases } from '../src/feedback.js';
import { BASE, makeApp, post } from './helpers.js';

const TOKENS = [
  { name: 'dienst', token: 's'.repeat(20), roles: [] },
  { name: 'chef', token: 'c'.repeat(20), roles: ['admin'] },
];
const USER = { Authorization: `Bearer ${'s'.repeat(20)}` };
const ADMIN = { Authorization: `Bearer ${'c'.repeat(20)}` };

const CASES_ON = { feedback: { casesEnabled: true } };
const CASE = { question: 'Wie viele Zeilen hat Umsatz.xlsx?', answer: 'Die Datei hat 42 Zeilen.', tools: ['Read', 'Python'] };

function rows(db: Db, table: string): Promise<Record<string, unknown>[]> {
  return db.all(`SELECT * FROM ${table}`);
}

function req(app: any, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) {
  return app.request(`${BASE}${path}`, {
    method,
    headers: { ...(body !== undefined ? { 'Content-Type': 'application/json' } : {}), ...headers },
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

describe('Rückmeldungen: Zählen', () => {
  it('zählt je Tag, Modell, Wertung und Grund', async () => {
    const { app, ctx } = makeApp();
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' })).status).toBe(200);
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' })).status).toBe(200);
    expect((await post(app, '/api/feedback', { rating: 'down', reason: 'falsch', model: 'testmodell' })).status).toBe(200);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell' })).status).toBe(200);
    const daily = (await rows(ctx.db, 'feedback_daily'));
    const find = (rating: string, reason: string) => daily.find((r) => r.rating === rating && r.reason === reason);
    expect(find('up', '')).toMatchObject({ day: dayKey(), model: 'testmodell', count: 2 });
    expect(find('down', 'falsch')).toMatchObject({ count: 1 });
    expect(find('down', '')).toMatchObject({ count: 1 });
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(0);
  });

  it('liefert Summen an Administratoren, Grund leer als null', async () => {
    const { app } = makeApp();
    await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' });
    await post(app, '/api/feedback', { rating: 'down', reason: 'langsam', model: 'testmodell' });
    const res = await req(app, 'GET', '/api/admin/feedback/summary?days=7');
    expect(res.status).toBe(200);
    const s = await res.json();
    expect(s.days).toBe(7);
    expect(s.rows).toEqual(
      expect.arrayContaining([
        { model: 'testmodell', rating: 'up', reason: null, count: 1 },
        { model: 'testmodell', rating: 'down', reason: 'langsam', count: 1 },
      ]),
    );
  });

  it('weist ungültige Angaben ab', async () => {
    const { app, ctx } = makeApp();
    for (const body of [
      { rating: 'mittel', model: 'testmodell' },
      { rating: 'down', reason: 'egal', model: 'testmodell' },
      { rating: 'up', reason: 'falsch', model: 'testmodell' },
      { rating: 'up' },
      { rating: 'up', model: 'testmodell', followUp: true },
    ]) {
      expect((await post(app, '/api/feedback', body)).status, JSON.stringify(body)).toBe(400);
    }
    const bad = await app.request(`${BASE}/api/feedback`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{kaputt' });
    expect(bad.status).toBe(400);
    expect((await rows(ctx.db, 'feedback_daily'))).toHaveLength(0);
  });

  it('zählt eine Wertung für ein Modell, das nicht mehr eingerichtet ist, unter "unbekannt"', async () => {
    const { app, ctx } = makeApp();
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'gibt-es-nicht' })).status).toBe(200);
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ model: 'unbekannt', count: 1 });
  });

  it('verlangt die Anmeldung', async () => {
    const { app } = makeApp({ serviceTokens: TOKENS });
    const res = await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' }, { Authorization: 'Bearer falsch' });
    expect(res.status).toBe(401);
  });
});

describe('Rückmeldungen: eingereichte Fälle', () => {
  it('speichert einen Fall nur mit "case"', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    await post(app, '/api/feedback', { rating: 'down', reason: 'unvollstaendig', model: 'testmodell' });
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(0);
    await post(app, '/api/feedback', { rating: 'down', reason: 'unvollstaendig', model: 'testmodell', case: CASE });
    const cases = (await rows(ctx.db, 'feedback_cases'));
    expect(cases).toHaveLength(1);
    expect(cases[0]).toMatchObject({ day: dayKey(), model: 'testmodell', rating: 'down', reason: 'unvollstaendig', question: CASE.question, answer: CASE.answer, status: 'neu' });
    expect(JSON.parse(String(cases[0]!.tools))).toEqual(['Read', 'Python']);
    // gezählt wird beide Male
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ count: 2 });
  });

  it('zählt ein nachgereichtes gutes Beispiel nicht doppelt', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' });
    const res = await post(app, '/api/feedback', { rating: 'up', model: 'testmodell', followUp: true, case: CASE });
    expect(res.status).toBe(200);
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ count: 1 });
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(1);
  });

  it('entfernt Anhang- und Ressourcenblöcke aus der Frage', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    const question = 'Fasse zusammen.\n\n<anhang name="geheim.txt">\nVertraulich\n</anhang>\n<ressource server="wiki">\nIntern\n</ressource>';
    await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, question } });
    const c = (await rows(ctx.db, 'feedback_cases'))[0]!;
    expect(c.question).toBe('Fasse zusammen.');
  });

  it('speichert keine Nutzerkennung, Abteilung oder Sitzung', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    await post(app, '/api/feedback', { rating: 'down', reason: 'datei', model: 'testmodell', case: CASE, user: 'dev', session: 's-123', department: 'Entwicklung' });
    for (const table of ['feedback_daily', 'feedback_cases']) {
      const cols = (
        await ctx.db.all<{ name: string }>(
          ctx.db.art === 'sqlite' ? `SELECT name FROM pragma_table_info('${table}')` : `SELECT column_name AS name FROM information_schema.columns WHERE table_schema = current_schema() AND table_name = '${table}'`,
        )
      ).map((c) => c.name);
      expect(cols).toContain('model');
      expect(cols.some((c) => /user|department|session|name|email/i.test(c)), `${table}: ${cols.join(',')}`).toBe(false);
      const dump = JSON.stringify((await rows(ctx.db, table)));
      for (const needle of ['dev', 'Entwickler', 'Entwicklung', 'entwickler@example.test', 's-123']) {
        expect(dump.includes(`"${needle}"`), `${table} enthält ${needle}`).toBe(false);
      }
      expect(dump).not.toContain('Entwicklung');
      expect(dump).not.toContain('s-123');
    }
  });

  it('prüft die Grenzen', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    const long = (n: number) => 'x'.repeat(n);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, question: long(8000) } })).status).toBe(200);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, question: long(8001) } })).status).toBe(400);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, answer: long(32001) } })).status).toBe(400);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, question: '' } })).status).toBe(400);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, tools: ['ok', 3] } })).status).toBe(400);
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, tools: Array.from({ length: 101 }, (_, i) => `T${i}`) } })).status).toBe(400);
    // 64 KB je Anfrage
    const big = await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: { ...CASE, answer: long(30000), question: long(8000), pad: long(40000) } });
    expect(big.status).toBe(413);
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(1);
  });

  it('drosselt auf 30 Anfragen je Minute und Nutzer', async () => {
    const { app } = makeApp({ serviceTokens: TOKENS });
    for (let i = 0; i < 30; i++) {
      expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' }, USER)).status).toBe(200);
    }
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' }, USER)).status).toBe(429);
    // anderer Nutzer ist nicht betroffen
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell' }, ADMIN)).status).toBe(200);
  });
});

describe('Rückmeldungen: Fälle abgeschaltet (Vorgabe)', () => {
  it('meldet den Schalter in /api/config', async () => {
    const off = await (await makeApp().app.request(`${BASE}/api/config`)).json();
    expect(off.features.feedbackCases).toBe(false);
    const on = await (await makeApp(CASES_ON).app.request(`${BASE}/api/config`)).json();
    expect(on.features.feedbackCases).toBe(true);
  });

  it('zählt die Wertung, speichert aber keinen Fall; ein nachgereichter Fall ergibt 404', async () => {
    const { app, ctx } = makeApp();
    expect(ctx.config.feedback.casesEnabled).toBe(false);
    expect((await post(app, '/api/feedback', { rating: 'down', reason: 'falsch', model: 'testmodell', case: CASE })).status).toBe(200);
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ count: 1 });
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(0);
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell', followUp: true, case: CASE })).status).toBe(404);
    expect((await rows(ctx.db, 'feedback_daily'))).toHaveLength(1);
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(0);
  });
});

describe('Rückmeldungen: Obergrenzen für Fälle', () => {
  it('nimmt je Nutzer und Tag höchstens 20 Fälle an, zählt aber weiter', async () => {
    const { app, ctx } = makeApp({ ...CASES_ON, serviceTokens: TOKENS });
    for (let i = 0; i < 20; i++) {
      expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: CASE }, USER)).status).toBe(200);
    }
    // der 21. Fall wird gezählt, aber nicht gespeichert
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: CASE }, USER)).status).toBe(200);
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(20);
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ count: 21 });
    // nachgereicht über der Grenze: abgewiesen, nicht gezählt
    expect((await post(app, '/api/feedback', { rating: 'up', model: 'testmodell', followUp: true, case: CASE }, USER)).status).toBe(429);
    // anderer Nutzer ist nicht betroffen
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: CASE }, ADMIN)).status).toBe(200);
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(21);
  });

  it('speichert über der Gesamtgrenze keine weiteren Fälle', async () => {
    const { app, ctx } = makeApp(CASES_ON);
    await ctx.db.tx(async (t) => {
      for (let i = 0; i < FEEDBACK_LIMITS.casesTotal; i++) {
        await t.run("INSERT INTO feedback_cases(id,day,model,rating,reason,question,answer,tools,status) VALUES(?,?,'testmodell','down','','F','A','[]','neu')", `c${i}`, dayKey());
      }
    });
    expect((await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: CASE })).status).toBe(200);
    expect((await rows(ctx.db, 'feedback_cases'))).toHaveLength(FEEDBACK_LIMITS.casesTotal);
    expect((await rows(ctx.db, 'feedback_daily'))[0]).toMatchObject({ count: 1 });
  });
});

describe('Rückmeldungen: Verwaltung', () => {
  it('lässt nur Administratoren lesen und ändern', async () => {
    const { app } = makeApp({ serviceTokens: TOKENS });
    await post(app, '/api/feedback', { rating: 'down', model: 'testmodell', case: CASE }, USER);
    for (const [method, path, body] of [
      ['GET', '/api/admin/feedback/summary'],
      ['GET', '/api/admin/feedback/cases'],
      ['PATCH', '/api/admin/feedback/cases/x', { status: 'verworfen' }],
      ['DELETE', '/api/admin/feedback/cases/x'],
    ] as const) {
      expect((await req(app, method, path, body, USER)).status, `${method} ${path}`).toBe(403);
    }
    expect((await req(app, 'GET', '/api/admin/feedback/cases', undefined, ADMIN)).status).toBe(200);
  });

  it('prüft die Rolle auch selbst', async () => {
    const { ctx } = makeApp();
    const app = new Hono<AppEnv>();
    app.use('*', async (c, next) => {
      c.set('user', { id: 'u1', name: 'Nutzer', email: '', department: '', roles: [] } as any);
      await next();
    });
    app.route('/f', feedbackAdminRoutes(ctx));
    expect((await app.request(`${BASE}/f/cases`)).status).toBe(403);
    expect((await app.request(`${BASE}/f/summary`)).status).toBe(403);
  });

  it('listet, ändert und löscht Fälle', async () => {
    const { app } = makeApp(CASES_ON);
    await post(app, '/api/feedback', { rating: 'down', reason: 'missverstanden', model: 'testmodell', case: CASE });
    await post(app, '/api/feedback', { rating: 'up', model: 'testmodell', case: { ...CASE, question: 'Zweite Frage' } });
    const list = await (await req(app, 'GET', '/api/admin/feedback/cases')).json();
    expect(list.cases).toHaveLength(2);
    const down = list.cases.find((c: any) => c.rating === 'down');
    expect(down).toMatchObject({ model: 'testmodell', reason: 'missverstanden', question: CASE.question, answer: CASE.answer, tools: ['Read', 'Python'], status: 'neu' });
    expect(list.cases.find((c: any) => c.rating === 'up').reason).toBeNull();

    expect((await req(app, 'PATCH', `/api/admin/feedback/cases/${down.id}`, { status: 'uebernommen' })).status).toBe(200);
    expect((await req(app, 'PATCH', `/api/admin/feedback/cases/${down.id}`, { status: 'fertig' })).status).toBe(400);
    expect((await req(app, 'PATCH', '/api/admin/feedback/cases/unbekannt', { status: 'verworfen' })).status).toBe(404);
    const after = await (await req(app, 'GET', '/api/admin/feedback/cases')).json();
    expect(after.cases.find((c: any) => c.id === down.id).status).toBe('uebernommen');

    expect((await req(app, 'DELETE', `/api/admin/feedback/cases/${down.id}`)).status).toBe(200);
    expect((await req(app, 'DELETE', `/api/admin/feedback/cases/${down.id}`)).status).toBe(404);
    const rest = await (await req(app, 'GET', '/api/admin/feedback/cases')).json();
    expect(rest.cases).toHaveLength(1);
  });
});

describe('Rückmeldungen: Verfall', () => {
  it('hat 180 Tage als Vorgabe und lässt sich einstellen', () => {
    expect(makeApp().config.feedback.caseRetentionDays).toBe(180);
    expect(makeApp({ feedback: { caseRetentionDays: 30 } }).config.feedback.caseRetentionDays).toBe(30);
  });

  it('löscht abgelaufene Fälle und zeigt sie bis dahin nicht mehr an', async () => {
    const { app, ctx } = makeApp({ feedback: { caseRetentionDays: 180 } });
    const ins = (...p: string[]) => ctx.db.run("INSERT INTO feedback_cases(id,day,model,rating,reason,question,answer,tools,status) VALUES(?,?,?,?,'',?,?,'[]','neu')", ...p);
    const ago = (days: number) => dayKey(new Date(Date.now() - days * 86_400_000));
    await ins('alt', ago(200), 'testmodell', 'down', 'Alte Frage', 'Alte Antwort');
    await ins('frisch', ago(10), 'testmodell', 'down', 'Neue Frage', 'Neue Antwort');
    const shown = await (await req(app, 'GET', '/api/admin/feedback/cases')).json();
    expect(shown.cases.map((c: any) => c.id)).toEqual(['frisch']);
    await purgeFeedbackCases(ctx.db, 180);
    expect((await rows(ctx.db, 'feedback_cases')).map((r) => r.id)).toEqual(['frisch']);
  });
});
