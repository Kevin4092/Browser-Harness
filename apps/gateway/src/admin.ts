/**
 * Verwaltung: aggregierte Statistik (ohne Inhalte, ohne Personenbezug) und zentrale Anweisungen/Richtlinien.
 * Mitbestimmung: Es gibt bewusst keine Rangliste und keine Auswertung je Person. Abteilungen mit zu wenigen
 * aktiven Nutzern werden zu einer Sammelgruppe zusammengefasst.
 */
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { Announcement, PolicyRule } from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { dayKey, kvGet, kvSet } from './db.js';
import { readTextFile } from './config.js';
import { validateAnnouncements } from './announcements.js';
import { loadExtensions } from './extensions.js';

export interface InstructionOverrides {
  company?: string;
  departments?: Record<string, string>;
}

/** Wirksame Anweisungen: in der Datenbank überschriebene Werte vor der Konfigurationsdatei. */
export async function effectiveInstructions(ctx: Ctx): Promise<{ company?: string; departments: Record<string, string> }> {
  const c = ctx.config.instructions;
  const o = await kvGet<InstructionOverrides>(ctx.db, 'instructions');
  const departments: Record<string, string> = {};
  for (const [k, file] of Object.entries(c.departmentFiles)) {
    const t = readTextFile(file);
    if (t) departments[k] = t;
  }
  Object.assign(departments, c.departments);
  Object.assign(departments, o?.departments ?? {});
  return { company: o?.company ?? c.company ?? readTextFile(c.companyFile), departments };
}

/** Aktive Ankündigungen: in der Datenbank gesetzte Liste hat Vorrang vor der Konfigurationsdatei; abgelaufene entfallen. */
export async function activeAnnouncements(ctx: Ctx): Promise<Announcement[]> {
  const list = (await kvGet<Announcement[]>(ctx.db, 'announcements')) ?? ctx.config.announcements;
  return list.filter((a) => a.until === undefined || a.until > Date.now());
}

export async function effectivePolicies(ctx: Ctx): Promise<PolicyRule[]> {
  return (await kvGet<PolicyRule[]>(ctx.db, 'policies')) ?? ctx.config.policies;
}

export function validatePolicies(v: unknown): PolicyRule[] | string {
  if (!Array.isArray(v) || v.length > 500) return '"policies" muss eine Liste mit höchstens 500 Regeln sein.';
  const out: PolicyRule[] = [];
  for (const [i, p] of v.entries()) {
    if (!p || typeof p.pattern !== 'string' || !p.pattern.trim() || p.pattern.length > 300) return `Regel ${i + 1}: "pattern" fehlt oder ist zu lang.`;
    if (!['deny', 'ask', 'allow'].includes(p.action)) return `Regel ${i + 1}: "action" muss deny, ask oder allow sein.`;
    if (p.kinds !== undefined && (!Array.isArray(p.kinds) || p.kinds.some((k: unknown) => !['read', 'write', 'destructive'].includes(String(k))))) {
      return `Regel ${i + 1}: "kinds" darf nur read, write und destructive enthalten.`;
    }
    out.push({ pattern: p.pattern.trim(), action: p.action, ...(p.kinds?.length ? { kinds: p.kinds } : {}), ...(typeof p.reason === 'string' && p.reason ? { reason: p.reason.slice(0, 300) } : {}) });
  }
  return out;
}

const OTHERS = (min: number) => `Weitere (Gruppen unter ${min} Personen)`;

export function adminRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.use('*', async (c, next) => {
    if (!c.get('user')?.roles.includes('admin')) return c.json(errorBody('Dafür sind Administratorrechte nötig.', 'forbidden'), 403);
    await next();
  });

  r.get('/stats', async (c) => {
    const to = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('to') ?? '') ? c.req.query('to')! : dayKey();
    const from = /^\d{4}-\d{2}-\d{2}$/.test(c.req.query('from') ?? '') ? c.req.query('from')! : dayKey(new Date(Date.now() - 29 * 86_400_000));
    const min = ctx.config.stats.minGroupSize;
    const db = ctx.db;
    const q = (sql: string) => db.all<any>(sql, from, to);

    const totals = (await db.get<any>(
      'SELECT COALESCE(SUM(requests),0) AS requests, COALESCE(SUM(prompt_tokens),0) AS p, COALESCE(SUM(completion_tokens),0) AS c, COUNT(DISTINCT user_id) AS users FROM usage WHERE day BETWEEN ? AND ?',
      from,
      to,
    ))!;
    const byDay = (await q('SELECT day, SUM(requests) AS requests, SUM(prompt_tokens) AS p, SUM(completion_tokens) AS c, COUNT(DISTINCT user_id) AS users FROM usage WHERE day BETWEEN ? AND ? GROUP BY day ORDER BY day')).map((d) => ({
      day: d.day,
      requests: d.requests,
      promptTokens: d.p,
      completionTokens: d.c,
      activeUsers: d.users,
    }));
    const byModel = (await q('SELECT model, SUM(requests) AS requests, SUM(prompt_tokens) AS p, SUM(completion_tokens) AS c FROM usage WHERE day BETWEEN ? AND ? GROUP BY model ORDER BY requests DESC')).map((d) => ({
      model: d.model,
      requests: d.requests,
      promptTokens: d.p,
      completionTokens: d.c,
    }));

    // Abteilungen: kleine Gruppen zusammenfassen
    const dept = await q("SELECT department AS d, SUM(requests) AS requests, SUM(prompt_tokens) AS p, SUM(completion_tokens) AS c, COUNT(DISTINCT user_id) AS users FROM usage WHERE day BETWEEN ? AND ? GROUP BY department");
    const merged = new Map<string, { department: string; requests: number; tokens: number; activeUsers: number }>();
    for (const d of dept) {
      const small = d.users < min;
      const label = small ? OTHERS(min) : d.d || 'Ohne Abteilung';
      const e = merged.get(label) ?? { department: label, requests: 0, tokens: 0, activeUsers: 0 };
      e.requests += d.requests;
      e.tokens += d.p + d.c;
      e.activeUsers += d.users;
      merged.set(label, e);
    }
    // Auch die Sammelgruppe nur zeigen, wenn sie groß genug ist, sonst wäre sie einzelnen Personen zuzuordnen
    const rest = merged.get(OTHERS(min));
    if (rest && rest.activeUsers < min) merged.delete(OTHERS(min));
    const byDepartment = [...merged.values()].sort((a, b) => b.tokens - a.tokens);

    const byTool = (await q("SELECT tool, SUM(count) AS n, SUM(errors) AS e, SUM(total_ms) AS ms FROM events_daily WHERE day BETWEEN ? AND ? AND tool <> '' GROUP BY tool ORDER BY n DESC")).map((t) => ({
      tool: t.tool,
      count: t.n,
      errors: t.e,
      avgMs: t.n ? Math.round(t.ms / t.n) : 0,
    }));
    const events = (await q('SELECT day, type, SUM(count) AS n FROM events_daily WHERE day BETWEEN ? AND ? GROUP BY day, type ORDER BY day')).map((e) => ({ day: e.day, type: e.type, count: e.n }));

    return c.json({
      range: { from, to },
      hinweis: 'Aggregierte Metadaten. Keine Inhalte, keine Auswertung je Person.',
      minGroupSize: min,
      totals: { requests: totals.requests, promptTokens: totals.p, completionTokens: totals.c, activeUsers: totals.users },
      byDay,
      byDepartment,
      byModel,
      byTool,
      events,
    });
  });

  r.put('/announcements', bodyLimit({ maxSize: 64 * 1024, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) }), async (c) => {
    const b: any = await c.req.json().catch(() => null);
    const list = validateAnnouncements(b?.announcements);
    if (!list) return c.json(errorBody('"announcements" muss eine Liste (höchstens 20) von Einträgen mit "text" (höchstens 1000 Zeichen) sein.'), 400);
    await kvSet(ctx.db, 'announcements', list);
    return c.json({ ok: true });
  });

  r.get('/config', async (c) =>
    c.json({
      instructions: await effectiveInstructions(ctx),
      policies: await effectivePolicies(ctx),
      // Erweiterungen werden nur angezeigt; sie liegen als Dateien im Ordner extensionsDir
      extensions: loadExtensions(ctx.config.extensionsDir).map((x) => ({
        name: x.name,
        description: x.description,
        departments: x.departments,
        commands: x.commands.map((i) => i.name),
        agents: x.agents.map((i) => i.name),
        outputStyles: x.styles.map((i) => i.name),
        hooks: x.hooks.length,
        permissionRules: Object.values(x.permissions).reduce((n, l) => n + l.length, 0),
      })),
    }));

  r.put('/config', bodyLimit({ maxSize: 512 * 1024, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) }), async (c) => {
    let b: any;
    try {
      b = await c.req.json();
    } catch {
      return c.json(errorBody('Ungültiges JSON.'), 400);
    }
    if (b?.instructions !== undefined) {
      const i = b.instructions;
      const ok = (s: unknown) => s === undefined || (typeof s === 'string' && s.length <= 20_000);
      if (!i || typeof i !== 'object' || !ok(i.company)) return c.json(errorBody('"instructions.company" muss Text bis 20.000 Zeichen sein.'), 400);
      if (i.departments !== undefined && (typeof i.departments !== 'object' || Object.values(i.departments).some((v) => !ok(v)))) {
        return c.json(errorBody('"instructions.departments" muss ein Objekt Abteilung → Text sein.'), 400);
      }
      await kvSet(ctx.db, 'instructions', { company: i.company, departments: i.departments ?? {} } satisfies InstructionOverrides);
    }
    if (b?.policies !== undefined) {
      const p = validatePolicies(b.policies);
      if (typeof p === 'string') return c.json(errorBody(p), 400);
      await kvSet(ctx.db, 'policies', p);
    }
    return c.json({ ok: true, instructions: await effectiveInstructions(ctx), policies: await effectivePolicies(ctx) });
  });

  return r;
}
