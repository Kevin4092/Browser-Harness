/**
 * GET /api/me/usage: eigener Tagesverbrauch. Nur der eigene Wert von heute – die Kennung kommt ausschließlich
 * aus der Anmeldung, es gibt weder einen Parameter für Nutzer oder Tag noch einen Verlauf.
 */
import { Hono } from 'hono';
import type { OwnUsage } from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { dayKey, tokensUsedToday } from './db.js';

/** Eingehängt unter /api/me/usage; die Anmeldung verlangt bereits /api/* */
export function usageRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.get('/', async (c) => {
    const user = c.get('user')!;
    const configured = ctx.config.quotas.tokensPerDayPerUser;
    // Dienstkonten sind ausgenommen wie bei der Prüfung in chat.ts
    const limit = configured > 0 && !user.roles.includes('service') ? configured : 0;
    const used = await tokensUsedToday(ctx.db, user.id);
    const now = new Date();
    const body: OwnUsage = {
      day: dayKey(now),
      limit,
      used,
      remaining: limit > 0 ? Math.max(0, limit - used) : null,
      // Tagesgrenze ist die Serverzeit (dayKey)
      resetsAt: new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1).toISOString(),
    };
    return c.json(body);
  });
  return r;
}
