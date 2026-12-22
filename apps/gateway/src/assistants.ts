/** Assistenten: eigene Systemprompts. Gespeichert in SQLite oder aus Erweiterungen (assistenten/*.md, nicht editierbar). */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type { AssistantDef, GatewayUser } from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { hasCompanyAccess } from './auth.js';
import { activeExtensions, loadExtensions } from './extensions.js';
import { readableBases } from './knowledge.js';

interface Row {
  id: string;
  owner_id: string;
  owner_name: string;
  department: string;
  visibility: 'private' | 'department' | 'company';
  data: string;
}

const isAdmin = (u: GatewayUser) => u.roles.includes('admin');

function toDef(r: Row, u: GatewayUser): AssistantDef {
  const d = JSON.parse(r.data);
  return {
    id: r.id,
    ...d,
    source: r.visibility === 'private' ? 'personal' : 'company',
    visibility: r.visibility,
    owner: { id: r.owner_id, name: r.owner_name },
    editable: r.owner_id === u.id || (isAdmin(u) && r.visibility === 'company'),
  };
}

/** Alle für den Nutzer sichtbaren Assistenten: Erweiterungen, Firma, Abteilung, eigene. */
export function listAssistants(ctx: Ctx, u: GatewayUser): AssistantDef[] {
  const out: AssistantDef[] = [];
  const bases = readableBases(ctx.db, u);
  for (const x of activeExtensions(loadExtensions(ctx.config.extensionsDir), u.department, hasCompanyAccess(u))) {
    for (const a of x.assistants) {
      const kb = a.knowledge.map((ref) => bases.find((b) => b.id === ref || b.name === ref)?.id).filter((id): id is string => !!id);
      out.push({
        id: a.id,
        name: a.name,
        description: a.description,
        ...(a.icon ? { icon: a.icon } : {}),
        systemPrompt: a.systemPrompt,
        ...(kb.length ? { knowledgeBases: kb } : {}),
        ...(a.tools ? { tools: a.tools } : {}),
        ...(a.starters ? { starters: a.starters } : {}),
        ...(a.outputStyle ? { outputStyle: a.outputStyle } : {}),
        source: 'company',
        editable: false,
      });
    }
  }
  const all = ctx.db.prepare('SELECT * FROM assistants ORDER BY updated DESC').all() as unknown as Row[];
  for (const r of all) {
    const visible = r.owner_id === u.id || (r.visibility === 'company' && hasCompanyAccess(u)) || (r.visibility === 'department' && !!r.department && r.department === u.department);
    if (visible) out.push(toDef(r, u));
  }
  return out;
}

function clean(b: any, u: GatewayUser): { data: Record<string, unknown>; visibility: Row['visibility'] } | string {
  if (!b || typeof b !== 'object') return 'Ungültiges JSON.';
  const name = typeof b.name === 'string' ? b.name.trim() : '';
  if (!name || name.length > 80) return '"name" fehlt oder ist zu lang (höchstens 80 Zeichen).';
  if (typeof b.systemPrompt !== 'string' || b.systemPrompt.length > 20_000) return '"systemPrompt" fehlt oder ist zu lang (höchstens 20.000 Zeichen).';
  const strs = (v: unknown, max: number, len: number): string[] | undefined | null => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || v.length > max || v.some((x) => typeof x !== 'string' || !x.trim() || x.length > len)) return null;
    return v.map((x: string) => x.trim());
  };
  const knowledgeBases = strs(b.knowledgeBases, 20, 64);
  const tools = strs(b.tools, 60, 64);
  const starters = strs(b.starters, 6, 200);
  if (knowledgeBases === null || tools === null || starters === null) return '"knowledgeBases", "tools" oder "starters" ist ungültig.';
  if (b.description !== undefined && (typeof b.description !== 'string' || b.description.length > 300)) return '"description" darf höchstens 300 Zeichen haben.';
  if (b.icon !== undefined && (typeof b.icon !== 'string' || b.icon.length > 40)) return '"icon" ist zu lang.';
  if (b.outputStyle !== undefined && (typeof b.outputStyle !== 'string' || b.outputStyle.length > 64)) return '"outputStyle" ist zu lang.';
  const visibility = b.visibility ?? 'private';
  if (!['private', 'department', 'company'].includes(visibility)) return '"visibility" muss private, department oder company sein.';
  if (visibility === 'company' && (!isAdmin(u) || !hasCompanyAccess(u))) return 'Firmenassistenten dürfen nur Administratoren anlegen.';
  if (visibility === 'department' && !u.department) return 'Für einen Abteilungsassistenten braucht dein Konto eine Abteilung.';
  return {
    visibility,
    data: {
      name,
      description: typeof b.description === 'string' ? b.description : '',
      ...(b.icon ? { icon: b.icon } : {}),
      systemPrompt: b.systemPrompt,
      ...(knowledgeBases?.length ? { knowledgeBases } : {}),
      ...(tools?.length ? { tools } : {}),
      ...(starters?.length ? { starters } : {}),
      ...(b.outputStyle ? { outputStyle: b.outputStyle } : {}),
    },
  };
}

export function assistantRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const json = bodyLimit({ maxSize: ctx.config.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });
  const db = ctx.db;
  const find = (id: string) => db.prepare('SELECT * FROM assistants WHERE id = ?').get(id) as unknown as Row | undefined;

  r.get('/', (c) => c.json({ assistants: listAssistants(ctx, c.get('user')!) }));

  r.post('/', json, async (c) => {
    const u = c.get('user')!;
    const v = clean(await c.req.json().catch(() => null), u);
    if (typeof v === 'string') return c.json(errorBody(v), 400);
    const mine = (db.prepare('SELECT COUNT(*) AS n FROM assistants WHERE owner_id = ?').get(u.id) as { n: number }).n;
    if (mine >= 100) return c.json(errorBody('Du hast bereits 100 Assistenten angelegt.'), 413);
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare('INSERT INTO assistants(id,owner_id,owner_name,department,visibility,data,created,updated) VALUES(?,?,?,?,?,?,?,?)').run(
      id, u.id, u.name, v.visibility === 'department' ? (u.department ?? '') : '', v.visibility, JSON.stringify(v.data), now, now,
    );
    return c.json(toDef(find(id)!, u), 201);
  });

  r.put('/:id', json, async (c) => {
    const u = c.get('user')!;
    if (c.req.param('id').startsWith('erweiterung:')) return c.json(errorBody('Assistenten aus Erweiterungen lassen sich nicht ändern.', 'forbidden'), 403);
    const row = find(c.req.param('id'));
    const visible = row && listAssistants(ctx, u).some((a) => a.id === row.id);
    if (!row || !visible) return c.json(errorBody('Assistent nicht gefunden.'), 404);
    if (!toDef(row, u).editable) return c.json(errorBody('Dieser Assistent darf nur sein Besitzer ändern.', 'forbidden'), 403);
    const v = clean(await c.req.json().catch(() => null), u);
    if (typeof v === 'string') return c.json(errorBody(v), 400);
    const dept = v.visibility === 'department' ? (row.visibility === 'department' ? row.department : (u.department ?? '')) : '';
    db.prepare('UPDATE assistants SET visibility=?, department=?, data=?, updated=? WHERE id=?').run(v.visibility, dept, JSON.stringify(v.data), Date.now(), row.id);
    return c.json(toDef(find(row.id)!, u));
  });

  r.delete('/:id', (c) => {
    const u = c.get('user')!;
    const id = c.req.param('id');
    const row = find(id);
    if (!row || !listAssistants(ctx, u).some((a) => a.id === id)) {
      return id.startsWith('erweiterung:') ? c.json(errorBody('Assistenten aus Erweiterungen lassen sich nicht ändern.', 'forbidden'), 403) : c.json(errorBody('Assistent nicht gefunden.'), 404);
    }
    if (!toDef(row, u).editable) return c.json(errorBody('Dieser Assistent darf nur sein Besitzer löschen.', 'forbidden'), 403);
    db.prepare('DELETE FROM assistants WHERE id = ?').run(id);
    return c.json({ ok: true });
  });

  return r;
}
