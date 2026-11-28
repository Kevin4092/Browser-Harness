/**
 * Rückmeldungen zu Antworten: POST /api/feedback (Zähler, optional ein eingereichter Fall) und
 * /api/admin/feedback (Summen, Fälle; nur Administratoren). Tabellen: feedback_daily, feedback_cases (db.ts).
 * Rumpf aus AP0 – die Umsetzung folgt in AP4.
 */
import { Hono } from 'hono';
import { errorBody, type AppEnv, type Ctx } from './context.js';

/** Eingehängt unter /api/feedback */
export function feedbackRoutes(_ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.post('/', (c) => c.json(errorBody('Noch nicht verfügbar.'), 501));
  return r;
}

/** Eingehängt unter /api/admin/feedback (die Rollenprüfung von /api/admin greift zusätzlich) */
export function feedbackAdminRoutes(_ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.all('*', (c) => c.json(errorBody('Noch nicht verfügbar.'), 501));
  return r;
}
