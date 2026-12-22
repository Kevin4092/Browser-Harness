/**
 * Wissenssammlungen (geteiltes Wissen) und Nutzerverzeichnis.
 * Sichtbarkeit: private = nur Besitzer, shared = Besitzer + Mitglieder, department = ganze Abteilung (+ Mitglieder),
 * company = alle (+ Mitglieder). Auch Administratoren sehen fremde private Sammlungen nicht.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import type {
  DirectoryUser,
  GatewayUser,
  KnowledgeBase,
  KnowledgeEntry,
  KnowledgeEntrySummary,
  KnowledgeMember,
  KnowledgeRole,
  KnowledgeSearchResult,
  KnowledgeVisibility,
} from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import { hasCompanyAccess } from './auth.js';
import { backfillVectors, findHit, fold, ftsIndex, ftsRemove, ftsSearch, ftsSync, removeVectors, rrf, scheduleIndexing, searchTerms, snippetAt, vectorSearch } from './knowledge-search.js';

const NO_COMPANY = 'Mit deinem Konto kannst du nichts firmenweit freigeben.';
const VIS: KnowledgeVisibility[] = ['private', 'shared', 'department', 'company'];
const RANK: Record<KnowledgeRole, number> = { reader: 1, editor: 2, owner: 3 };

interface KbRow {
  id: string;
  name: string;
  description: string;
  owner_id: string;
  owner_name: string;
  visibility: KnowledgeVisibility;
  department: string;
  default_role: 'reader' | 'editor';
  created: number;
  updated: number;
}
interface EntryRow {
  id: string;
  base_id: string;
  title: string;
  content: string;
  tags: string;
  source: string | null;
  author_id: string;
  author_name: string;
  created: number;
  updated: number;
}

/** Rolle des Nutzers in einer Sammlung oder null, wenn sie ihm verborgen bleibt. */
export function kbRole(db: Ctx['db'], b: { id: string; owner_id: string; visibility: string; department: string; default_role: 'reader' | 'editor' }, u: GatewayUser): KnowledgeRole | null {
  if (b.owner_id === u.id) return 'owner';
  let best: KnowledgeRole | null = null;
  const bump = (x: KnowledgeRole) => {
    if (!best || RANK[x] > RANK[best]) best = x;
  };
  const m = db.prepare('SELECT role FROM kb_members WHERE base_id = ? AND user_id = ?').get(b.id, u.id) as { role: 'editor' | 'reader' } | undefined;
  if (m) bump(m.role);
  if (b.visibility === 'company' && hasCompanyAccess(u)) bump(b.default_role);
  if (b.visibility === 'department' && b.department && u.department === b.department) bump(b.default_role);
  return best;
}

/** Lesbare Sammlungen (ID und Name), z. B. zum Auflösen von Verweisen in Assistenten. */
export function readableBases(db: Ctx['db'], u: GatewayUser): { id: string; name: string }[] {
  return (db.prepare('SELECT * FROM kb').all() as any[]).filter((b) => kbRole(db, b, u)).map((b) => ({ id: b.id, name: b.name }));
}

/** Merkt sich Nutzer für die Kollegensuche (höchstens stündlich je Nutzer, wenn sich nichts ändert). */
export function touchUser(ctx: Ctx, seen: Map<string, string>, u: GatewayUser): void {
  if (u.roles.includes('service')) return;
  const sig = `${u.name}|${u.department ?? ''}`;
  const last = seen.get(u.id);
  if (last === sig) return;
  seen.set(u.id, sig);
  ctx.db
    .prepare('INSERT INTO users_dir(id,name,department,last_seen) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, department=excluded.department, last_seen=excluded.last_seen')
    .run(u.id, u.name, u.department ?? '', Date.now());
}

export function knowledgeRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const db = ctx.db;
  ftsSync(db);
  setTimeout(() => backfillVectors(ctx), 500).unref(); // fehlende Vektoren im Hintergrund nachziehen
  const reindex = (id: string) => {
    const row = db.prepare('SELECT id, base_id, title, content, tags FROM kb_entries WHERE id = ?').get(id) as unknown as Parameters<typeof ftsIndex>[1];
    ftsIndex(db, row);
    scheduleIndexing(ctx, row);
  };
  const json = bodyLimit({ maxSize: ctx.config.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });

  const membersOf = (id: string): KnowledgeMember[] =>
    (db.prepare('SELECT user_id, name, role FROM kb_members WHERE base_id = ? ORDER BY name').all(id) as any[]).map((m) => ({ userId: m.user_id, name: m.name || undefined, role: m.role }));

  const roleOf = (b: KbRow, u: GatewayUser): KnowledgeRole | null => kbRole(db, b, u);

  function view(b: KbRow, role: KnowledgeRole): KnowledgeBase {
    const n = (db.prepare('SELECT COUNT(*) AS n FROM kb_entries WHERE base_id = ?').get(b.id) as { n: number }).n;
    const lastEntry = (db.prepare('SELECT MAX(updated) AS u FROM kb_entries WHERE base_id = ?').get(b.id) as { u: number | null }).u ?? 0;
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      owner: { id: b.owner_id, name: b.owner_name },
      visibility: b.visibility,
      ...(b.visibility === 'department' ? { department: b.department } : {}),
      defaultRole: b.default_role,
      members: membersOf(b.id),
      myRole: role,
      entryCount: n,
      updated: Math.max(b.updated, lastEntry),
    };
  }

  /** Lädt die Sammlung und prüft die Mindestrolle; sonst Fehlerantwort. */
  function access(c: any, min: KnowledgeRole): { b: KbRow; role: KnowledgeRole } | Response {
    const u = c.get('user') as GatewayUser;
    const b = db.prepare('SELECT * FROM kb WHERE id = ?').get(c.req.param('id')) as KbRow | undefined;
    const role = b ? roleOf(b, u) : null;
    if (!b || !role) return c.json(errorBody('Sammlung nicht gefunden.'), 404);
    if (RANK[role] < RANK[min]) return c.json(errorBody(min === 'owner' ? 'Das darf nur der Besitzer.' : 'Dafür fehlt die Schreibberechtigung.', 'forbidden'), 403);
    return { b, role };
  }

  function cleanMembers(v: unknown, ownerId: string, visible: boolean): KnowledgeMember[] | string {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 200) return '"members" muss eine Liste mit höchstens 200 Einträgen sein.';
    const out = new Map<string, KnowledgeMember>();
    for (const m of v) {
      if (!m || typeof m.userId !== 'string' || !m.userId || !['editor', 'reader'].includes(m.role)) return 'Jedes Mitglied braucht "userId" und "role" (editor oder reader).';
      if (m.userId === ownerId) continue;
      // Ohne Verzeichniszugriff keine Namen zu fremden Kennungen nachschlagen
      const known = visible ? (db.prepare('SELECT name FROM users_dir WHERE id = ?').get(m.userId) as { name: string } | undefined) : undefined;
      out.set(m.userId, { userId: m.userId, name: known?.name ?? (typeof m.name === 'string' ? m.name.slice(0, 100) : undefined), role: m.role });
    }
    return [...out.values()];
  }

  const saveMembers = (id: string, members: KnowledgeMember[]) => {
    db.prepare('DELETE FROM kb_members WHERE base_id = ?').run(id);
    const ins = db.prepare('INSERT INTO kb_members(base_id,user_id,name,role) VALUES(?,?,?,?)');
    for (const m of members) ins.run(id, m.userId, m.name ?? '', m.role);
  };

  const readJson = async (c: any): Promise<any | null> => {
    try {
      const b = await c.req.json();
      return b && typeof b === 'object' ? b : null;
    } catch {
      return null;
    }
  };

  // ---------------------------------------------------------------- Sammlungen
  r.get('/', (c) => {
    const u = c.get('user')!;
    const bases: KnowledgeBase[] = [];
    for (const b of db.prepare('SELECT * FROM kb ORDER BY name').all() as unknown as KbRow[]) {
      const role = roleOf(b, u);
      if (role) bases.push(view(b, role));
    }
    return c.json({ bases });
  });

  r.post('/', json, async (c) => {
    const u = c.get('user')!;
    const b = await readJson(c);
    const name = typeof b?.name === 'string' ? b.name.trim() : '';
    if (!name || name.length > 100) return c.json(errorBody('"name" fehlt oder ist zu lang (höchstens 100 Zeichen).'), 400);
    if (!VIS.includes(b.visibility)) return c.json(errorBody(`"visibility" muss ${VIS.join(', ')} sein.`), 400);
    if (b.visibility === 'department' && !u.department) return c.json(errorBody('Für eine Abteilungssammlung braucht dein Konto eine Abteilung.'), 400);
    if (b.visibility === 'company' && !hasCompanyAccess(u)) return c.json(errorBody(NO_COMPANY, 'forbidden'), 403);
    const description = typeof b.description === 'string' ? b.description.slice(0, 500) : '';
    const members = cleanMembers(b.members, u.id, hasCompanyAccess(u));
    if (typeof members === 'string') return c.json(errorBody(members), 400);
    const mine = (db.prepare('SELECT COUNT(*) AS n FROM kb WHERE owner_id = ?').get(u.id) as { n: number }).n;
    if (mine >= 100) return c.json(errorBody('Du hast bereits 100 Sammlungen angelegt.'), 413);
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare('INSERT INTO kb(id,name,description,owner_id,owner_name,visibility,department,default_role,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)').run(
      id,
      name,
      description,
      u.id,
      u.name,
      b.visibility,
      b.visibility === 'department' ? (u.department ?? '') : '',
      b.defaultRole === 'editor' ? 'editor' : 'reader',
      now,
      now,
    );
    saveMembers(id, members);
    return c.json(view(db.prepare('SELECT * FROM kb WHERE id = ?').get(id) as unknown as KbRow, 'owner'), 201);
  });

  r.patch('/:id', json, async (c) => {
    const a = access(c, 'owner');
    if (a instanceof Response) return a;
    const u = c.get('user')!;
    const b = await readJson(c);
    if (!b) return c.json(errorBody('Ungültiges JSON.'), 400);
    const row = { ...a.b };
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 100) return c.json(errorBody('"name" ist ungültig.'), 400);
      row.name = b.name.trim();
    }
    if (b.description !== undefined) row.description = String(b.description).slice(0, 500);
    if (b.visibility !== undefined) {
      if (!VIS.includes(b.visibility)) return c.json(errorBody(`"visibility" muss ${VIS.join(', ')} sein.`), 400);
      if (b.visibility === 'department' && !u.department) return c.json(errorBody('Für eine Abteilungssammlung braucht dein Konto eine Abteilung.'), 400);
      if (b.visibility === 'company' && !hasCompanyAccess(u)) return c.json(errorBody(NO_COMPANY, 'forbidden'), 403);
      row.visibility = b.visibility;
      row.department = b.visibility === 'department' ? (u.department ?? '') : '';
    }
    if (b.defaultRole !== undefined) row.default_role = b.defaultRole === 'editor' ? 'editor' : 'reader';
    if (b.members !== undefined) {
      const m = cleanMembers(b.members, u.id, hasCompanyAccess(u));
      if (typeof m === 'string') return c.json(errorBody(m), 400);
      saveMembers(row.id, m);
    }
    db.prepare('UPDATE kb SET name=?, description=?, visibility=?, department=?, default_role=?, updated=? WHERE id=?').run(row.name, row.description, row.visibility, row.department, row.default_role, Date.now(), row.id);
    return c.json(view(db.prepare('SELECT * FROM kb WHERE id = ?').get(row.id) as unknown as KbRow, 'owner'));
  });

  r.delete('/:id', (c) => {
    const a = access(c, 'owner');
    if (a instanceof Response) return a;
    db.prepare('DELETE FROM kb_fts WHERE base_id = ?').run(a.b.id);
    db.prepare('DELETE FROM kb_chunks WHERE base_id = ?').run(a.b.id);
    db.prepare('DELETE FROM kb_entries WHERE base_id = ?').run(a.b.id);
    db.prepare('DELETE FROM kb_members WHERE base_id = ?').run(a.b.id);
    db.prepare('DELETE FROM kb WHERE id = ?').run(a.b.id);
    return c.json({ ok: true });
  });

  // ---------------------------------------------------------------- Suche über alle Sammlungen
  // Rechte werden zuerst geprüft: gesucht wird nur in Sammlungen, die der Nutzer lesen darf.
  r.post('/search', json, async (c) => {
    const u = c.get('user')!;
    const b = await readJson(c);
    const query = typeof b?.query === 'string' ? b.query : '';
    const ts = searchTerms(query);
    if (!ts.length) return c.json(errorBody('"query" fehlt.'), 400);
    const limit = Math.min(Math.max(Number(b?.limit) || 8, 1), 25);
    const only = Array.isArray(b?.baseIds) ? new Set(b.baseIds.map(String)) : null;
    const names = new Map<string, string>();
    for (const base of db.prepare('SELECT * FROM kb').all() as unknown as KbRow[]) {
      if ((!only || only.has(base.id)) && roleOf(base, u)) names.set(base.id, base.name);
    }
    const ids = [...names.keys()];
    const fts = ftsSearch(db, ts, ids, 50);
    const vec = await vectorSearch(ctx, query, ids, 50); // leer ohne Embedding-Dienst oder bei Fehler
    const fused = rrf([fts.map((h) => h.entryId), vec.map((h) => h.entryId)]);
    const vecByEntry = new Map(vec.map((h) => [h.entryId, h]));
    const top = [...fused.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit);
    const results: KnowledgeSearchResult[] = [];
    for (const [entryId, score] of top) {
      const e = db.prepare('SELECT * FROM kb_entries WHERE id = ?').get(entryId) as EntryRow | undefined;
      if (!e || !names.has(e.base_id)) continue;
      let at = findHit(e.content, query);
      if (at < 0) at = vecByEntry.get(entryId)?.start ?? 0;
      results.push({ baseId: e.base_id, baseName: names.get(e.base_id)!, entryId, title: e.title, snippet: snippetAt(e.content, at), score: Math.round(score * 10000) / 10000 });
    }
    return c.json({ results });
  });

  // ---------------------------------------------------------------- Einträge
  const summary = (e: EntryRow, snippet: string): KnowledgeEntrySummary => ({
    id: e.id,
    baseId: e.base_id,
    title: e.title,
    tags: JSON.parse(e.tags),
    snippet,
    author: { id: e.author_id, name: e.author_name },
    updated: e.updated,
  });

  r.get('/:id/entries', (c) => {
    const a = access(c, 'reader');
    if (a instanceof Response) return a;
    const q = c.req.query('q')?.trim();
    const ts = q ? searchTerms(q) : [];
    const out: KnowledgeEntrySummary[] = [];
    if (ts.length) {
      for (const h of ftsSearch(db, ts, [a.b.id], 200)) {
        const e = db.prepare('SELECT * FROM kb_entries WHERE id = ?').get(h.entryId) as EntryRow | undefined;
        if (e) out.push(summary(e, snippetAt(e.content, Math.max(0, findHit(e.content, q!)))));
      }
    } else {
      const rows = db.prepare('SELECT * FROM kb_entries WHERE base_id = ? ORDER BY updated DESC LIMIT 500').all(a.b.id) as unknown as EntryRow[];
      for (const e of rows) out.push(summary(e, snippetAt(e.content, 0)));
    }
    return c.json({ entries: out });
  });

  const entryOf = (c: any, baseId: string): EntryRow | undefined => db.prepare('SELECT * FROM kb_entries WHERE id = ? AND base_id = ?').get(c.req.param('entryId'), baseId) as EntryRow | undefined;
  const fullEntry = (e: EntryRow): KnowledgeEntry => ({
    id: e.id,
    baseId: e.base_id,
    title: e.title,
    tags: JSON.parse(e.tags),
    author: { id: e.author_id, name: e.author_name },
    updated: e.updated,
    content: e.content,
    ...(e.source ? { source: e.source } : {}),
    created: e.created,
  });

  r.get('/:id/entries/:entryId', (c) => {
    const a = access(c, 'reader');
    if (a instanceof Response) return a;
    const e = entryOf(c, a.b.id);
    return e ? c.json(fullEntry(e)) : c.json(errorBody('Eintrag nicht gefunden.'), 404);
  });

  function cleanEntry(b: any): { title: string; content: string; tags: string[]; source?: string } | string {
    const title = typeof b?.title === 'string' ? b.title.trim() : '';
    if (!title || title.length > 200) return '"title" fehlt oder ist zu lang (höchstens 200 Zeichen).';
    if (typeof b.content !== 'string' || b.content.length > 200_000) return '"content" fehlt oder ist zu lang (höchstens 200.000 Zeichen).';
    let tags: string[] = [];
    if (b.tags !== undefined) {
      if (!Array.isArray(b.tags) || b.tags.length > 20 || b.tags.some((t: unknown) => typeof t !== 'string' || t.length > 40)) return '"tags" darf höchstens 20 Schlagwörter à 40 Zeichen enthalten.';
      tags = [...new Set((b.tags as string[]).map((t) => t.trim()).filter(Boolean))];
    }
    return { title, content: b.content, tags, ...(typeof b.source === 'string' && b.source ? { source: b.source.slice(0, 300) } : {}) };
  }

  r.post('/:id/entries', json, async (c) => {
    const a = access(c, 'editor');
    if (a instanceof Response) return a;
    const u = c.get('user')!;
    const e = cleanEntry(await readJson(c));
    if (typeof e === 'string') return c.json(errorBody(e), 400);
    const n = (db.prepare('SELECT COUNT(*) AS n FROM kb_entries WHERE base_id = ?').get(a.b.id) as { n: number }).n;
    if (n >= 5000) return c.json(errorBody('Die Sammlung enthält bereits 5000 Einträge.'), 413);
    const id = crypto.randomUUID();
    const now = Date.now();
    db.prepare('INSERT INTO kb_entries(id,base_id,title,content,tags,source,author_id,author_name,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)').run(id, a.b.id, e.title, e.content, JSON.stringify(e.tags), e.source ?? null, u.id, u.name, now, now);
    reindex(id);
    return c.json(fullEntry(db.prepare('SELECT * FROM kb_entries WHERE id = ?').get(id) as unknown as EntryRow), 201);
  });

  r.put('/:id/entries/:entryId', json, async (c) => {
    const a = access(c, 'editor');
    if (a instanceof Response) return a;
    const old = entryOf(c, a.b.id);
    if (!old) return c.json(errorBody('Eintrag nicht gefunden.'), 404);
    const e = cleanEntry(await readJson(c));
    if (typeof e === 'string') return c.json(errorBody(e), 400);
    db.prepare('UPDATE kb_entries SET title=?, content=?, tags=?, source=?, updated=? WHERE id=?').run(e.title, e.content, JSON.stringify(e.tags), e.source ?? old.source, Date.now(), old.id);
    reindex(old.id);
    return c.json(fullEntry(db.prepare('SELECT * FROM kb_entries WHERE id = ?').get(old.id) as unknown as EntryRow));
  });

  r.delete('/:id/entries/:entryId', (c) => {
    const a = access(c, 'editor');
    if (a instanceof Response) return a;
    const old = entryOf(c, a.b.id);
    if (!old) return c.json(errorBody('Eintrag nicht gefunden.'), 404);
    db.prepare('DELETE FROM kb_entries WHERE id = ?').run(old.id);
    ftsRemove(db, old.id);
    removeVectors(db, old.id);
    return c.json({ ok: true });
  });

  return r;
}

/** GET /api/users?q= — Kollegen zum Teilen suchen. */
export function userDirectoryRoute(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.get('/', (c) => {
    const me = c.get('user')!;
    if (!hasCompanyAccess(me)) return c.json({ users: [] });
    const q = fold(c.req.query('q') ?? '').trim();
    const rows = ctx.db.prepare('SELECT id, name, department FROM users_dir WHERE id <> ? ORDER BY name').all(me.id) as { id: string; name: string; department: string }[];
    const users: DirectoryUser[] = rows
      .filter((u) => !q || fold(u.name).includes(q) || fold(u.department).includes(q))
      .slice(0, 20)
      .map((u) => ({ id: u.id, name: u.name, ...(u.department ? { department: u.department } : {}) }));
    return c.json({ users });
  });
  return r;
}
