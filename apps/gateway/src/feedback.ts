/**
 * Rückmeldungen zu Antworten: POST /api/feedback (Zähler, optional ein eingereichter Fall) und
 * /api/admin/feedback (Summen, Fälle; nur Administratoren). Tabellen: feedback_daily, feedback_cases (db.ts).
 *
 * Datenschutzgrenze: Gezählt wird nur (Tag, Modell, Wertung, Grund). Ein Fall (Frage, Antwort, Werkzeugnamen) wird nur
 * gespeichert, wenn feedback.casesEnabled an ist und der Client ihn ausdrücklich mitschickt (Häkchen mit Vorschau).
 * Obergrenzen: je Nutzer und Tag `casesPerUserDay` Fälle (nur im Arbeitsspeicher), insgesamt `casesTotal`. Nie gespeichert werden Nutzer,
 * Abteilung, Sitzung oder eine genaue Uhrzeit; die Drossel hält die Nutzerkennung nur kurz im Arbeitsspeicher.
 */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { FeedbackCase, FeedbackCaseStatus, FeedbackReason } from '@bh/model-client';
import { errorBody, type AppEnv, type Ctx } from './context.js';
import { dayKey, type Sql } from './db.js';

export const FEEDBACK_REASONS: readonly FeedbackReason[] = ['falsch', 'unvollstaendig', 'missverstanden', 'datei', 'langsam', 'sonstiges'];
const STATUSES: readonly FeedbackCaseStatus[] = ['neu', 'uebernommen', 'verworfen'];

export const FEEDBACK_LIMITS = {
  bodyBytes: 64 * 1024,
  questionChars: 8_000,
  answerChars: 32_000,
  tools: 100,
  perMinute: 30,
  casesPerUserDay: 20,
  casesTotal: 5_000,
} as const;

/** Modellname, unter dem Wertungen für nicht mehr eingerichtete Modelle gezählt werden */
export const UNKNOWN_MODEL = 'unbekannt';

const TOOL_NAME = /^[\w.:-]{1,100}$/;
const BLOCK_RE = /^<anhang name="[^>\n]*>\n[\s\S]*?\n<\/anhang>(?=\n|$)/gm;
const RESOURCE_RE = /^<ressource server="[^>\n]*>\n[\s\S]*?\n<\/ressource>(?=\n|$)/gm;

/** Entfernt Anhang- und Ressourcenblöcke (zweite Sicherung; der Client schickt sie ohnehin nicht). */
function stripBlocks(text: string): string {
  return text.replace(BLOCK_RE, '').replace(RESOURCE_RE, '').replace(/\n{3,}/g, '\n\n').trim();
}

function cutoffDay(days: number): string {
  return dayKey(new Date(Date.now() - days * 86_400_000));
}

/** Löscht eingereichte Fälle, die älter als `retentionDays` sind (main.ts, täglich). */
export async function purgeFeedbackCases(db: Sql, retentionDays: number): Promise<void> {
  await db.run('DELETE FROM feedback_cases WHERE day < ?', cutoffDay(retentionDays));
}

/** Gleitendes Fenster je Nutzer, nur im Arbeitsspeicher. */
function createThrottle(limit: number, windowMs: number) {
  const hits = new Map<string, number[]>();
  return (key: string): boolean => {
    const now = Date.now();
    const recent = (hits.get(key) ?? []).filter((t) => now - t < windowMs);
    if (recent.length >= limit) {
      hits.set(key, recent);
      return false;
    }
    recent.push(now);
    hits.set(key, recent);
    if (hits.size > 10_000) {
      for (const [k, list] of hits) if (!list.some((t) => now - t < windowMs)) hits.delete(k);
    }
    return true;
  };
}

/** Fälle je Nutzer und Kalendertag, nur im Arbeitsspeicher (beim Tageswechsel geleert). */
function createDailyCap(limit: number) {
  let day = '';
  const counts = new Map<string, number>();
  const roll = () => {
    const today = dayKey();
    if (today !== day) {
      day = today;
      counts.clear();
    }
  };
  return {
    /** Prüft und belegt in einem Schritt, damit gleichzeitige Anfragen die Grenze nicht überholen */
    take(key: string): boolean {
      roll();
      const n = counts.get(key) ?? 0;
      if (n >= limit) return false;
      counts.set(key, n + 1);
      return true;
    },
    giveBack(key: string): void {
      const n = counts.get(key);
      if (n) counts.set(key, n - 1);
    },
  };
}

type Parsed =
  | { ok: true; rating: 'up' | 'down'; reason: FeedbackReason | ''; model: string; followUp: boolean; case?: { question: string; answer: string; tools: string[] } }
  | { ok: false; message: string };

function parseBody(b: any, models: Set<string>): Parsed {
  if (!b || typeof b !== 'object') return { ok: false, message: 'Ungültige Rückmeldung.' };
  if (b.rating !== 'up' && b.rating !== 'down') return { ok: false, message: '"rating" muss "up" oder "down" sein.' };
  if (typeof b.model !== 'string' || !b.model) return { ok: false, message: 'Unbekanntes Modell.' };
  // Ein inzwischen entferntes Modell soll die Wertung nicht scheitern lassen; der Name wird nicht übernommen
  const model = models.has(b.model) ? b.model : UNKNOWN_MODEL;
  let reason: FeedbackReason | '' = '';
  if (b.reason !== undefined && b.reason !== null && b.reason !== '') {
    if (b.rating !== 'down' || !FEEDBACK_REASONS.includes(b.reason)) return { ok: false, message: 'Ungültiger Grund.' };
    reason = b.reason;
  }
  const followUp = b.followUp === true;
  if (b.case === undefined || b.case === null) {
    if (followUp) return { ok: false, message: 'Ein nachgereichter Fall braucht Frage und Antwort.' };
    return { ok: true, rating: b.rating, reason, model, followUp };
  }
  const c = b.case;
  if (typeof c !== 'object' || typeof c.question !== 'string' || typeof c.answer !== 'string') return { ok: false, message: 'Der Fall braucht Frage und Antwort.' };
  if (c.question.length > FEEDBACK_LIMITS.questionChars) return { ok: false, message: `Die Frage ist zu lang (höchstens ${FEEDBACK_LIMITS.questionChars.toLocaleString('de-DE')} Zeichen).` };
  if (c.answer.length > FEEDBACK_LIMITS.answerChars) return { ok: false, message: `Die Antwort ist zu lang (höchstens ${FEEDBACK_LIMITS.answerChars.toLocaleString('de-DE')} Zeichen).` };
  const tools = c.tools ?? [];
  if (!Array.isArray(tools) || tools.length > FEEDBACK_LIMITS.tools || !tools.every((t: unknown) => typeof t === 'string' && TOOL_NAME.test(t))) {
    return { ok: false, message: '"tools" muss eine Liste von Werkzeugnamen sein.' };
  }
  const question = stripBlocks(c.question);
  const answer = c.answer.trim();
  if (!question || !answer) return { ok: false, message: 'Der Fall braucht Frage und Antwort.' };
  return { ok: true, rating: b.rating, reason, model, followUp, case: { question, answer, tools: [...new Set<string>(tools)] } };
}

/** Eingehängt unter /api/feedback (Anmeldung prüft app.ts für alle /api/*) */
export function feedbackRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const allow = createThrottle(FEEDBACK_LIMITS.perMinute, 60_000);
  const daily = createDailyCap(FEEDBACK_LIMITS.casesPerUserDay);
  r.post(
    '/',
    async (c, next) => {
      const user = c.get('user');
      if (!user) return c.json(errorBody('Nicht angemeldet.', 'unauthorized'), 401);
      if (!allow(user.id)) return c.json(errorBody('Zu viele Rückmeldungen. Versuch es in einer Minute noch einmal.', 'rate_limited'), 429);
      await next();
    },
    bodyLimit({ maxSize: FEEDBACK_LIMITS.bodyBytes, onError: (c) => c.json(errorBody('Die Rückmeldung ist zu groß (höchstens 64 KB).'), 413) }),
    async (c) => {
      let raw: unknown;
      try {
        raw = await c.req.json();
      } catch {
        return c.json(errorBody('Ungültiges JSON.'), 400);
      }
      const p = parseBody(raw, new Set(ctx.config.models.map((m) => m.id)));
      if (!p.ok) return c.json(errorBody(p.message), 400);
      const userId = c.get('user')!.id;
      // Fälle abgeschaltet: eine Wertung zählt weiter, ein nachgereichter Fall hat kein Ziel
      if (!ctx.config.feedback.casesEnabled && p.followUp) return c.json(errorBody('Das Einreichen von Fällen ist abgeschaltet.', 'not_found'), 404);
      const reserved = !!p.case && ctx.config.feedback.casesEnabled && daily.take(userId);
      let storeCase = false;
      const day = dayKey();
      try {
        // Gesamtgrenze prüfen und Fall speichern als Einheit
        const abgewiesen = await ctx.db.tx(
          async (t) => {
            storeCase = reserved && Number((await t.get<{ n: number }>('SELECT COUNT(*) AS n FROM feedback_cases'))!.n) < FEEDBACK_LIMITS.casesTotal;
            if (p.followUp && !storeCase) return true;
            if (!p.followUp) {
              await t.run(
                `INSERT INTO feedback_daily(day,model,rating,reason,count) VALUES(?,?,?,?,1)
                 ON CONFLICT(day,model,rating,reason) DO UPDATE SET count=feedback_daily.count+1`,
                day,
                p.model,
                p.rating,
                p.reason,
              );
            }
            if (p.case && storeCase) {
              await t.run(
                "INSERT INTO feedback_cases(id,day,model,rating,reason,question,answer,tools,status) VALUES(?,?,?,?,?,?,?,?,'neu')",
                randomUUID(),
                day,
                p.model,
                p.rating,
                p.reason,
                p.case.question,
                p.case.answer,
                JSON.stringify(p.case.tools),
              );
            }
            return false;
          },
          p.case ? 'feedback-faelle' : undefined,
        );
        if (abgewiesen) return c.json(errorBody('Heute können keine weiteren Fälle eingereicht werden.', 'rate_limited'), 429);
      } catch (e) {
        storeCase = false;
        throw e;
      } finally {
        if (reserved && !storeCase) daily.giveBack(userId);
      }
      return c.json({ ok: true, ...(p.case && !storeCase ? { caseStored: false } : {}) });
    },
  );
  return r;
}

interface CaseRow {
  id: string;
  day: string;
  model: string;
  rating: 'up' | 'down';
  reason: string;
  question: string;
  answer: string;
  tools: string;
  status: FeedbackCaseStatus;
}

function toCase(row: CaseRow): FeedbackCase {
  let tools: string[] = [];
  try {
    const t = JSON.parse(row.tools);
    if (Array.isArray(t)) tools = t.filter((x): x is string => typeof x === 'string');
  } catch {
    /* leer lassen */
  }
  return { ...row, reason: (row.reason || null) as FeedbackReason | null, tools };
}

/** Eingehängt unter /api/admin/feedback (die Rollenprüfung von /api/admin greift zusätzlich) */
export function feedbackAdminRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.use('*', async (c, next) => {
    if (!c.get('user')?.roles.includes('admin')) return c.json(errorBody('Dafür sind Administratorrechte nötig.', 'forbidden'), 403);
    await next();
  });

  r.get('/summary', async (c) => {
    const asked = Number(c.req.query('days'));
    const days = Math.max(1, Math.min(ctx.config.stats.retentionDays, Number.isFinite(asked) && asked > 0 ? Math.round(asked) : 30));
    const rows = await ctx.db.all<{ model: string; rating: 'up' | 'down'; reason: string; count: number }>(
      `SELECT model, rating, reason, SUM(count) AS count FROM feedback_daily WHERE day >= ?
       GROUP BY model, rating, reason ORDER BY model, rating, reason`,
      cutoffDay(days - 1),
    );
    return c.json({ days, rows: rows.map((x) => ({ model: x.model, rating: x.rating, reason: (x.reason || null) as FeedbackReason | null, count: Number(x.count) })) });
  });

  r.get('/cases', async (c) => {
    const rows = await ctx.db.all<CaseRow>(
      'SELECT id, day, model, rating, reason, question, answer, tools, status FROM feedback_cases WHERE day >= ? ORDER BY day DESC, rowid DESC LIMIT 500',
      cutoffDay(ctx.config.feedback.caseRetentionDays),
    );
    return c.json({ cases: rows.map(toCase) });
  });

  r.patch('/cases/:id', bodyLimit({ maxSize: 1024, onError: (c) => c.json(errorBody('Zu groß.'), 413) }), async (c) => {
    let b: any;
    try {
      b = await c.req.json();
    } catch {
      return c.json(errorBody('Ungültiges JSON.'), 400);
    }
    if (!STATUSES.includes(b?.status)) return c.json(errorBody('Ungültiger Status.'), 400);
    const res = await ctx.db.run('UPDATE feedback_cases SET status = ? WHERE id = ?', b.status, c.req.param('id'));
    if (!Number(res.changes)) return c.json(errorBody('Diesen Fall gibt es nicht (mehr).'), 404);
    return c.json({ ok: true });
  });

  r.delete('/cases/:id', async (c) => {
    const res = await ctx.db.run('DELETE FROM feedback_cases WHERE id = ?', c.req.param('id'));
    if (!Number(res.changes)) return c.json(errorBody('Diesen Fall gibt es nicht (mehr).'), 404);
    return c.json({ ok: true });
  });

  return r;
}
