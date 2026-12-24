/**
 * Wissenssammlungen (geteiltes Wissen) und Nutzerverzeichnis.
 * Sichtbarkeit: private = nur Besitzer, shared = Besitzer + Mitglieder, department = ganze Abteilung (+ Mitglieder),
 * company = alle (+ Mitglieder). Auch Administratoren sehen fremde private Sammlungen nicht.
 */
import crypto from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import {
  uploadedFileName,
  UPLOADED_SOURCE,
  type DirectoryUser,
  type GatewayUser,
  type KnowledgeBase,
  type KnowledgeEntry,
  type KnowledgeEntrySummary,
  type KnowledgeFile,
  type KnowledgeMember,
  type KnowledgeRole,
  type KnowledgeSearchResult,
  type KnowledgeVisibility,
} from '@bh/model-client';
import type { AppEnv, Ctx } from './context.js';
import { errorBody } from './context.js';
import type { Sql } from './db.js';
import { hasCompanyAccess } from './auth.js';
import { findHit, fold, ftsIndex, ftsRemove, ftsSearch, ftsSync, removeVectors, rrf, scheduleIndexing, searchTerms, snippetAt, vectorSearch } from './knowledge-search.js';

/** Höchstzahl der Einträge je Sammlung und je hochgeladener Datei */
const MAX_ENTRIES = 5000;
const MAX_FILE_ENTRIES = 1000;
const FULL = `Die Sammlung ist voll (höchstens ${MAX_ENTRIES} Einträge).`;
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

type RoleFields = { id: string; owner_id: string; visibility: string; department: string; default_role: 'reader' | 'editor' };

/** Rolle aus Sammlung und (falls vorhanden) Mitgliedschaft des Nutzers. */
function roleFrom(b: RoleFields, u: GatewayUser, member: 'editor' | 'reader' | undefined): KnowledgeRole | null {
  if (b.owner_id === u.id) return 'owner';
  let best: KnowledgeRole | null = null;
  const bump = (x: KnowledgeRole) => {
    if (!best || RANK[x] > RANK[best]) best = x;
  };
  if (member) bump(member);
  if (b.visibility === 'company' && hasCompanyAccess(u)) bump(b.default_role);
  if (b.visibility === 'department' && b.department && u.department === b.department) bump(b.default_role);
  return best;
}

/** Rolle des Nutzers in einer Sammlung oder null, wenn sie ihm verborgen bleibt. */
export async function kbRole(db: Sql, b: RoleFields, u: GatewayUser): Promise<KnowledgeRole | null> {
  const m = await db.get<{ role: 'editor' | 'reader' }>('SELECT role FROM kb_members WHERE base_id = ? AND user_id = ?', b.id, u.id);
  return roleFrom(b, u, m?.role);
}

/** Alle lesbaren Sammlungen mit der Rolle des Nutzers; zwei Abfragen statt einer je Sammlung. */
async function readable(db: Sql, u: GatewayUser): Promise<{ b: KbRow; role: KnowledgeRole }[]> {
  const bases = await db.all<KbRow>('SELECT * FROM kb ORDER BY name');
  const member = new Map((await db.all<{ base_id: string; role: 'editor' | 'reader' }>('SELECT base_id, role FROM kb_members WHERE user_id = ?', u.id)).map((m) => [m.base_id, m.role]));
  return bases.flatMap((b) => {
    const role = roleFrom(b, u, member.get(b.id));
    return role ? [{ b, role }] : [];
  });
}

/** Lesbare Sammlungen (ID und Name), z. B. zum Auflösen von Verweisen in Assistenten. */
export async function readableBases(db: Sql, u: GatewayUser): Promise<{ id: string; name: string }[]> {
  return (await readable(db, u)).map(({ b }) => ({ id: b.id, name: b.name }));
}

/** Merkt sich Nutzer für die Kollegensuche (höchstens stündlich je Nutzer, wenn sich nichts ändert). */
export async function touchUser(ctx: Ctx, seen: Map<string, string>, u: GatewayUser): Promise<void> {
  if (u.roles.includes('service')) return;
  const sig = `${u.name}|${u.department ?? ''}`;
  const last = seen.get(u.id);
  if (last === sig) return;
  seen.set(u.id, sig);
  try {
    await ctx.db.run(
      'INSERT INTO users_dir(id,name,department,last_seen) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name, department=excluded.department, last_seen=excluded.last_seen',
      u.id,
      u.name,
      u.department ?? '',
      Date.now(),
    );
  } catch (e) {
    // Nur das Verzeichnis: die Anfrage selbst (auch /healthz) soll daran nicht scheitern
    seen.delete(u.id);
    console.error('Nutzerverzeichnis nicht aktualisiert:', (e as Error).message);
  }
}

export function knowledgeRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const db = ctx.db;
  // Index einmal abgleichen; scheitert das (Datenbank weg), bei der nächsten Anfrage erneut
  let abgleich: Promise<void> | undefined;
  const abgeglichen = () =>
    (abgleich ??= ftsSync(db).catch((e) => {
      abgleich = undefined;
      console.error('Suchindex nicht abgeglichen:', (e as Error).message);
    }));
  void abgeglichen();
  r.use('*', async (_c, next) => {
    await abgeglichen();
    await next();
  });
  /** Volltext neu, alte Vektoren weg; gehört in die Transaktion, die den Eintrag schreibt */
  const reindex = async (t: Sql, id: string): Promise<EntryRow> => {
    const row = (await t.get<EntryRow>('SELECT * FROM kb_entries WHERE id = ?', id))!;
    await ftsIndex(t, db.art, row);
    await removeVectors(t, id);
    return row;
  };
  const json = bodyLimit({ maxSize: ctx.config.limits.jsonBodyBytes, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) });

  const membersOf = async (t: Sql, id: string): Promise<KnowledgeMember[]> =>
    (await t.all<{ user_id: string; name: string; role: 'editor' | 'reader' }>('SELECT user_id, name, role FROM kb_members WHERE base_id = ? ORDER BY name', id)).map((m) => ({ userId: m.user_id, name: m.name || undefined, role: m.role }));

  async function view(t: Sql, b: KbRow, role: KnowledgeRole): Promise<KnowledgeBase> {
    const stats = (await t.get<{ n: number; u: number | null }>('SELECT COUNT(*) AS n, MAX(updated) AS u FROM kb_entries WHERE base_id = ?', b.id))!;
    const n = stats.n;
    const lastEntry = stats.u ?? 0;
    return {
      id: b.id,
      name: b.name,
      description: b.description,
      owner: { id: b.owner_id, name: b.owner_name },
      visibility: b.visibility,
      ...(b.visibility === 'department' ? { department: b.department } : {}),
      defaultRole: b.default_role,
      members: await membersOf(t, b.id),
      myRole: role,
      entryCount: n,
      updated: Math.max(b.updated, lastEntry),
    };
  }

  /** Lädt die Sammlung und prüft die Mindestrolle; sonst Fehlerantwort. */
  async function access(c: any, t: Sql, min: KnowledgeRole): Promise<{ b: KbRow; role: KnowledgeRole } | Response> {
    const u = c.get('user') as GatewayUser;
    const b = await t.get<KbRow>('SELECT * FROM kb WHERE id = ?', c.req.param('id'));
    const role = b ? await kbRole(t, b, u) : null;
    if (!b || !role) return c.json(errorBody('Sammlung nicht gefunden.'), 404);
    if (RANK[role] < RANK[min]) return c.json(errorBody(min === 'owner' ? 'Das darf nur der Besitzer.' : 'Dafür fehlt die Schreibberechtigung.', 'forbidden'), 403);
    return { b, role };
  }

  /** Prüfen, lesen und schreiben an einer Sammlung: je Sammlung nacheinander, auch über Instanzen */
  const locked = <T>(c: any, fn: (t: Sql) => Promise<T>) => db.tx(fn, `kb:${c.req.param('id')}`);

  async function cleanMembers(v: unknown, ownerId: string, visible: boolean): Promise<KnowledgeMember[] | string> {
    if (v === undefined) return [];
    if (!Array.isArray(v) || v.length > 200) return '"members" muss eine Liste mit höchstens 200 Einträgen sein.';
    const out = new Map<string, KnowledgeMember>();
    for (const m of v) {
      if (!m || typeof m.userId !== 'string' || !m.userId || !['editor', 'reader'].includes(m.role)) return 'Jedes Mitglied braucht "userId" und "role" (editor oder reader).';
      if (m.userId === ownerId) continue;
      // Ohne Verzeichniszugriff keine Namen zu fremden Kennungen nachschlagen
      const known = visible ? await db.get<{ name: string }>('SELECT name FROM users_dir WHERE id = ?', m.userId) : undefined;
      out.set(m.userId, { userId: m.userId, name: known?.name ?? (typeof m.name === 'string' ? m.name.slice(0, 100) : undefined), role: m.role });
    }
    return [...out.values()];
  }

  const saveMembers = async (t: Sql, id: string, members: KnowledgeMember[]) => {
    await t.run('DELETE FROM kb_members WHERE base_id = ?', id);
    for (const m of members) await t.run('INSERT INTO kb_members(base_id,user_id,name,role) VALUES(?,?,?,?)', id, m.userId, m.name ?? '', m.role);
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
  r.get('/', async (c) => {
    const u = c.get('user')!;
    const bases: KnowledgeBase[] = [];
    for (const { b, role } of await readable(db, u)) bases.push(await view(db, b, role));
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
    const members = await cleanMembers(b.members, u.id, hasCompanyAccess(u));
    if (typeof members === 'string') return c.json(errorBody(members), 400);
    const id = crypto.randomUUID();
    const now = Date.now();
    return db.tx(async (t) => {
      const { n } = (await t.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb WHERE owner_id = ?', u.id))!;
      if (n >= 100) return c.json(errorBody('Du hast bereits 100 Sammlungen angelegt.'), 413);
      await t.run(
        'INSERT INTO kb(id,name,description,owner_id,owner_name,visibility,department,default_role,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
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
      await saveMembers(t, id, members);
      return c.json(await view(t, (await t.get<KbRow>('SELECT * FROM kb WHERE id = ?', id))!, 'owner'), 201);
    }, `kb-besitzer:${u.id}`);
  });

  r.patch('/:id', json, async (c) => {
    const early = await access(c, db, 'owner');
    if (early instanceof Response) return early;
    const u = c.get('user')!;
    const b = await readJson(c);
    if (!b) return c.json(errorBody('Ungültiges JSON.'), 400);
    const patch: Partial<KbRow> = {};
    if (b.name !== undefined) {
      if (typeof b.name !== 'string' || !b.name.trim() || b.name.length > 100) return c.json(errorBody('"name" ist ungültig.'), 400);
      patch.name = b.name.trim();
    }
    if (b.description !== undefined) patch.description = String(b.description).slice(0, 500);
    if (b.visibility !== undefined) {
      if (!VIS.includes(b.visibility)) return c.json(errorBody(`"visibility" muss ${VIS.join(', ')} sein.`), 400);
      if (b.visibility === 'department' && !u.department) return c.json(errorBody('Für eine Abteilungssammlung braucht dein Konto eine Abteilung.'), 400);
      if (b.visibility === 'company' && !hasCompanyAccess(u)) return c.json(errorBody(NO_COMPANY, 'forbidden'), 403);
      patch.visibility = b.visibility;
      patch.department = b.visibility === 'department' ? (u.department ?? '') : '';
    }
    if (b.defaultRole !== undefined) patch.default_role = b.defaultRole === 'editor' ? 'editor' : 'reader';
    let members: KnowledgeMember[] | undefined;
    if (b.members !== undefined) {
      const m = await cleanMembers(b.members, u.id, hasCompanyAccess(u));
      if (typeof m === 'string') return c.json(errorBody(m), 400);
      members = m;
    }
    return locked(c, async (t) => {
      // Neu lesen: sonst überschriebe eine gleichzeitige Änderung die andere
      const a = await access(c, t, 'owner');
      if (a instanceof Response) return a;
      const row = { ...a.b, ...patch };
      if (members) await saveMembers(t, row.id, members);
      await t.run('UPDATE kb SET name=?, description=?, visibility=?, department=?, default_role=?, updated=? WHERE id=?', row.name, row.description, row.visibility, row.department, row.default_role, Date.now(), row.id);
      return c.json(await view(t, (await t.get<KbRow>('SELECT * FROM kb WHERE id = ?', row.id))!, 'owner'));
    });
  });

  r.delete('/:id', (c) =>
    locked(c, async (t) => {
      const a = await access(c, t, 'owner');
      if (a instanceof Response) return a;
      for (const table of ['kb_fts', 'kb_chunks', 'kb_entries', 'kb_members']) await t.run(`DELETE FROM ${table} WHERE base_id = ?`, a.b.id);
      await t.run('DELETE FROM kb WHERE id = ?', a.b.id);
      return c.json({ ok: true });
    }),
  );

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
    for (const { b: base } of await readable(db, u)) {
      if (!only || only.has(base.id)) names.set(base.id, base.name);
    }
    const ids = [...names.keys()];
    const fts = await ftsSearch(db, ts, ids, 50);
    const vec = await vectorSearch(ctx, query, ids, 50); // leer ohne Embedding-Dienst oder bei Fehler
    const fused = rrf([fts.map((h) => h.entryId), vec.map((h) => h.entryId)]);
    const vecByEntry = new Map(vec.map((h) => [h.entryId, h]));
    const top = [...fused.entries()].sort((x, y) => y[1] - x[1]).slice(0, limit);
    const results: KnowledgeSearchResult[] = [];
    for (const [entryId, score] of top) {
      const e = await db.get<EntryRow>('SELECT * FROM kb_entries WHERE id = ?', entryId);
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

  r.get('/:id/entries', async (c) => {
    const a = await access(c, db, 'reader');
    if (a instanceof Response) return a;
    const q = c.req.query('q')?.trim();
    const ts = q ? searchTerms(q) : [];
    const out: KnowledgeEntrySummary[] = [];
    if (ts.length) {
      for (const h of await ftsSearch(db, ts, [a.b.id], 200)) {
        const e = await db.get<EntryRow>('SELECT * FROM kb_entries WHERE id = ?', h.entryId);
        if (e) out.push(summary(e, snippetAt(e.content, Math.max(0, findHit(e.content, q!)))));
      }
    } else {
      for (const e of await db.all<EntryRow>('SELECT * FROM kb_entries WHERE base_id = ? ORDER BY updated DESC LIMIT 500', a.b.id)) out.push(summary(e, snippetAt(e.content, 0)));
    }
    return c.json({ entries: out });
  });

  const entryOf = (c: any, t: Sql, baseId: string) => t.get<EntryRow>('SELECT * FROM kb_entries WHERE id = ? AND base_id = ?', c.req.param('entryId'), baseId);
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

  r.get('/:id/entries/:entryId', async (c) => {
    const a = await access(c, db, 'reader');
    if (a instanceof Response) return a;
    const e = await entryOf(c, db, a.b.id);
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

  const countEntries = async (t: Sql, baseId: string) => (await t.get<{ n: number }>('SELECT COUNT(*) AS n FROM kb_entries WHERE base_id = ?', baseId))!.n;

  const insertEntry = async (t: Sql, baseId: string, id: string, e: Exclude<ReturnType<typeof cleanEntry>, string>, u: GatewayUser, at: number): Promise<EntryRow> => {
    await t.run(
      'INSERT INTO kb_entries(id,base_id,title,content,tags,source,author_id,author_name,created,updated) VALUES(?,?,?,?,?,?,?,?,?,?)',
      id, baseId, e.title, e.content, JSON.stringify(e.tags), e.source ?? null, u.id, u.name, at, at,
    );
    return reindex(t, id);
  };

  const removeEntry = async (t: Sql, id: string): Promise<void> => {
    await t.run('DELETE FROM kb_entries WHERE id = ?', id);
    await ftsRemove(t, id);
    await removeVectors(t, id);
  };

  r.post('/:id/entries', json, async (c) => {
    const early = await access(c, db, 'editor');
    if (early instanceof Response) return early;
    const u = c.get('user')!;
    const e = cleanEntry(await readJson(c));
    if (typeof e === 'string') return c.json(errorBody(e), 400);
    const id = crypto.randomUUID();
    const now = Date.now();
    let row: EntryRow | undefined;
    const res = await locked(c, async (t) => {
      // Unter der Sperre erneut: die Sammlung kann inzwischen gelöscht sein, sonst bliebe ein verwaister Eintrag
      const a = await access(c, t, 'editor');
      if (a instanceof Response) return a;
      if ((await countEntries(t, a.b.id)) >= MAX_ENTRIES) return c.json(errorBody(FULL), 413);
      row = await insertEntry(t, a.b.id, id, e, u, now);
      return c.json(fullEntry(row), 201);
    });
    if (row) scheduleIndexing(ctx, [row]);
    return res;
  });

  r.put('/:id/entries/:entryId', json, async (c) => {
    const early = await access(c, db, 'editor');
    if (early instanceof Response) return early;
    if (!(await entryOf(c, db, early.b.id))) return c.json(errorBody('Eintrag nicht gefunden.'), 404);
    const e = cleanEntry(await readJson(c));
    if (typeof e === 'string') return c.json(errorBody(e), 400);
    let row: EntryRow | undefined;
    const res = await locked(c, async (t) => {
      const a = await access(c, t, 'editor');
      if (a instanceof Response) return a;
      const old = await entryOf(c, t, a.b.id);
      if (!old) return c.json(errorBody('Eintrag nicht gefunden.'), 404);
      await t.run('UPDATE kb_entries SET title=?, content=?, tags=?, source=?, updated=? WHERE id=?', e.title, e.content, JSON.stringify(e.tags), e.source ?? old.source, Date.now(), old.id);
      row = await reindex(t, old.id);
      return c.json(fullEntry(row));
    });
    if (row) scheduleIndexing(ctx, [row]);
    return res;
  });

  r.delete('/:id/entries/:entryId', (c) =>
    locked(c, async (t) => {
      const a = await access(c, t, 'editor');
      if (a instanceof Response) return a;
      const old = await entryOf(c, t, a.b.id);
      if (!old) return c.json(errorBody('Eintrag nicht gefunden.'), 404);
      await removeEntry(t, old.id);
      return c.json({ ok: true });
    }),
  );

  // ---------------------------------------------------------------- Hochgeladene Dateien
  // Eine Datei ist die Gruppe der Einträge mit derselben Herkunft. Sie wird immer ganz gespeichert, ersetzt oder gelöscht.
  // Den Text liest der Browser aus; die Datei selbst kommt nie hier an.
  const fileName = (v: unknown): string | null => {
    const name = typeof v === 'string' ? v.normalize('NFC').trim() : '';
    return name && name.length <= 255 && !/[\u0000-\u001f]/.test(name) ? name : null;
  };
  const BAD_NAME = '"name" fehlt oder ist kein gültiger Dateiname.';
  const fileEntries = async (t: Sql, baseId: string, name: string) => (await t.all<{ id: string }>('SELECT id FROM kb_entries WHERE base_id = ? AND source = ?', baseId, UPLOADED_SOURCE + name)).map((e) => e.id);

  r.get('/:id/files', async (c) => {
    const a = await access(c, db, 'reader');
    if (a instanceof Response) return a;
    const rows = await db.all<{ source: string; n: number; u: number }>('SELECT source, COUNT(*) AS n, MAX(updated) AS u FROM kb_entries WHERE base_id = ? AND source IS NOT NULL GROUP BY source ORDER BY source', a.b.id);
    const files: KnowledgeFile[] = [];
    for (const row of rows) {
      const name = uploadedFileName(row.source);
      if (name !== null) files.push({ name, entries: row.n, updated: row.u });
    }
    return c.json({ files });
  });

  const text = bodyLimit({ maxSize: ctx.config.limits.fileBodyBytes, onError: (c) => c.json(errorBody('Der Text der Datei ist zu groß.'), 413) });
  r.put('/:id/files', text, async (c) => {
    const early = await access(c, db, 'editor');
    if (early instanceof Response) return early;
    const u = c.get('user')!;
    const b = await readJson(c);
    const name = fileName(b?.name);
    if (!name) return c.json(errorBody(BAD_NAME), 400);
    if (!Array.isArray(b.entries) || !b.entries.length || b.entries.length > MAX_FILE_ENTRIES) return c.json(errorBody(`"entries" muss 1 bis ${MAX_FILE_ENTRIES} Einträge enthalten.`), 400);
    const list: Exclude<ReturnType<typeof cleanEntry>, string>[] = [];
    for (const raw of b.entries) {
      const e = cleanEntry({ title: raw?.title, content: raw?.content, source: UPLOADED_SOURCE + name });
      if (typeof e === 'string') return c.json(errorBody(e), 400);
      list.push(e);
    }
    const now = Date.now();
    let rows: EntryRow[] = [];
    const res = await locked(c, async (t) => {
      const a = await access(c, t, 'editor');
      if (a instanceof Response) return a;
      const old = await fileEntries(t, a.b.id, name);
      if (old.length && b.replace !== true) return c.json(errorBody(`„${name}“ gibt es in dieser Sammlung schon.`, 'file_exists'), 409);
      if ((await countEntries(t, a.b.id)) - old.length + list.length > MAX_ENTRIES) return c.json(errorBody(FULL), 413);
      for (const id of old) await removeEntry(t, id);
      const added: EntryRow[] = [];
      // Die Liste zeigt das Neueste zuerst: Mit absteigenden Zeiten steht der erste Teil oben
      for (const [i, e] of list.entries()) added.push(await insertEntry(t, a.b.id, crypto.randomUUID(), e, u, now - i));
      rows = added;
      return c.json({ name, entries: list.length, updated: now } satisfies KnowledgeFile, old.length ? 200 : 201);
    });
    scheduleIndexing(ctx, rows);
    return res;
  });

  r.delete('/:id/files', (c) =>
    locked(c, async (t) => {
      const a = await access(c, t, 'editor');
      if (a instanceof Response) return a;
      const name = fileName(c.req.query('name'));
      if (!name) return c.json(errorBody(BAD_NAME), 400);
      const old = await fileEntries(t, a.b.id, name);
      if (!old.length) return c.json(errorBody('Datei nicht gefunden.'), 404);
      for (const id of old) await removeEntry(t, id);
      return c.json({ ok: true });
    }),
  );

  return r;
}

/** GET /api/users?q= — Kollegen zum Teilen suchen. */
export function userDirectoryRoute(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  r.get('/', async (c) => {
    const me = c.get('user')!;
    if (!hasCompanyAccess(me)) return c.json({ users: [] });
    const q = fold(c.req.query('q') ?? '').trim();
    const rows = await ctx.db.all<{ id: string; name: string; department: string }>('SELECT id, name, department FROM users_dir WHERE id <> ? ORDER BY name', me.id);
    const users: DirectoryUser[] = rows
      .filter((u) => !q || fold(u.name).includes(q) || fold(u.department).includes(q))
      .slice(0, 20)
      .map((u) => ({ id: u.id, name: u.name, ...(u.department ? { department: u.department } : {}) }));
    return c.json({ users });
  });
  return r;
}
