/**
 * GET /api/me/usage: eigener Tagesverbrauch (nur der eigene Wert von heute).
 * Rumpf aus AP0 – die Umsetzung folgt in AP5.
 */
import { Hono } from 'hono';
import { errorBody, type AppEnv, type Ctx } from './context.js';

export function usageRoutes(_ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.get('/', (c) => c.json(errorBody('Noch nicht verfügbar.'), 501));
  return r;
}
