/** Persistenz mit dem eingebauten node:sqlite. Speichert nur Metadaten und Nutzerdaten, keine Gesprächsinhalte. */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export type Db = DatabaseSync;

export function dayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

export function openDb(dataDir: string): Db {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, 'gateway.db');
  }
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA busy_timeout = 5000;
    CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS user_data (
      user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated INTEGER NOT NULL,
      PRIMARY KEY (user_id, key)
    );
    CREATE TABLE IF NOT EXISTS assistants (
      id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '',
      visibility TEXT NOT NULL, data TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    -- Verzeichnis der bekannten Nutzer (zum Teilen von Wissenssammlungen)
    CREATE TABLE IF NOT EXISTS users_dir (id TEXT PRIMARY KEY, name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '', last_seen INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS kb (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, visibility TEXT NOT NULL, department TEXT NOT NULL DEFAULT '',
      default_role TEXT NOT NULL DEFAULT 'reader', created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE TABLE IF NOT EXISTS kb_members (base_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT NOT NULL DEFAULT '', role TEXT NOT NULL, PRIMARY KEY (base_id, user_id));
    CREATE TABLE IF NOT EXISTS kb_entries (
      id TEXT PRIMARY KEY, base_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
      source TEXT, author_id TEXT NOT NULL, author_name TEXT NOT NULL, created INTEGER NOT NULL, updated INTEGER NOT NULL
    );
    CREATE INDEX IF NOT EXISTS kb_entries_base ON kb_entries(base_id);
    -- Volltextindex der Wissenseinträge (Umlaute/Groß-Klein vor dem Einfügen gefaltet, siehe knowledge-search.ts)
    CREATE VIRTUAL TABLE IF NOT EXISTS kb_fts USING fts5(entry_id UNINDEXED, base_id UNINDEXED, title, content, tags, tokenize='unicode61 remove_diacritics 2');
    -- Vektoren je Textabschnitt (Float32-BLOB, normalisiert); start/len verweisen in den Eintragstext
    CREATE TABLE IF NOT EXISTS kb_chunks (
      entry_id TEXT NOT NULL, base_id TEXT NOT NULL, idx INTEGER NOT NULL, start INTEGER NOT NULL, len INTEGER NOT NULL, vec BLOB NOT NULL,
      PRIMARY KEY (entry_id, idx)
    );
    CREATE INDEX IF NOT EXISTS kb_chunks_base ON kb_chunks(base_id);
    -- Verbrauch je Nutzer und Tag: dient der Kontingentprüfung; ausgegeben wird nur der eigene Wert von heute
    -- an den Nutzer selbst (GET /api/me/usage), nie an Dritte und nie als Verlauf.
    CREATE TABLE IF NOT EXISTS usage (
      day TEXT NOT NULL, user_id TEXT NOT NULL, model TEXT NOT NULL, department TEXT NOT NULL DEFAULT '',
      requests INTEGER NOT NULL DEFAULT 0, prompt_tokens INTEGER NOT NULL DEFAULT 0, completion_tokens INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, user_id, model)
    );
    -- Werkzeugereignisse ohne Personenbezug
    CREATE TABLE IF NOT EXISTS events_daily (
      day TEXT NOT NULL, type TEXT NOT NULL, tool TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0, errors INTEGER NOT NULL DEFAULT 0, total_ms INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, type, tool)
    );
    -- Rückmeldungen zu Antworten: nur Zähler, ohne Personenbezug (reason '' = ohne Grund)
    CREATE TABLE IF NOT EXISTS feedback_daily (
      day TEXT NOT NULL, model TEXT NOT NULL, rating TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
      count INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (day, model, rating, reason)
    );
    -- Freiwillig eingereichte Fälle (einzige Ausnahme von „keine Inhalte“): ohne Nutzer, Abteilung, Sitzung;
    -- Zeit nur als Tag; lesen dürfen nur Administratoren; Verfall nach feedback.caseRetentionDays.
    CREATE TABLE IF NOT EXISTS feedback_cases (
      id TEXT PRIMARY KEY, day TEXT NOT NULL, model TEXT NOT NULL, rating TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
      question TEXT NOT NULL, answer TEXT NOT NULL, tools TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'neu'
    );
    CREATE INDEX IF NOT EXISTS feedback_cases_day ON feedback_cases(day);
    -- Zentrale Word-/PowerPoint-Vorlagen (templates.ts); ext = Endung der hochgeladenen Datei
    CREATE TABLE IF NOT EXISTS office_templates (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, ext TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
      standard INTEGER NOT NULL DEFAULT 0, size INTEGER NOT NULL, data BLOB NOT NULL, updated INTEGER NOT NULL,
      UNIQUE (kind, name)
    );
  `);
  return db;
}

export function kvGet<T>(db: Db, key: string): T | undefined {
  const row = db.prepare('SELECT value FROM kv WHERE key = ?').get(key) as { value: string } | undefined;
  if (!row) return undefined;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return undefined;
  }
}

export function kvSet(db: Db, key: string, value: unknown): void {
  db.prepare('INSERT INTO kv(key,value,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated').run(
    key,
    JSON.stringify(value),
    Date.now(),
  );
}

export function tokensUsedToday(db: Db, userId: string): number {
  const row = db
    .prepare('SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS n FROM usage WHERE day = ? AND user_id = ?')
    .get(dayKey(), userId) as { n: number };
  return Number(row.n);
}

export function recordUsage(db: Db, e: { userId: string; department: string; model: string; promptTokens: number; completionTokens: number }): void {
  db.prepare(
    `INSERT INTO usage(day,user_id,model,department,requests,prompt_tokens,completion_tokens) VALUES(?,?,?,?,1,?,?)
     ON CONFLICT(day,user_id,model) DO UPDATE SET requests=requests+1, department=excluded.department,
       prompt_tokens=prompt_tokens+excluded.prompt_tokens, completion_tokens=completion_tokens+excluded.completion_tokens`,
  ).run(dayKey(), e.userId, e.model, e.department, Math.round(e.promptTokens), Math.round(e.completionTokens));
}

export function recordEvent(db: Db, e: { type: string; tool?: string; ok?: boolean; durationMs?: number }): void {
  db.prepare(
    `INSERT INTO events_daily(day,type,tool,count,errors,total_ms) VALUES(?,?,?,1,?,?)
     ON CONFLICT(day,type,tool) DO UPDATE SET count=count+1, errors=errors+excluded.errors, total_ms=total_ms+excluded.total_ms`,
  ).run(dayKey(), e.type, e.tool ?? '', e.ok === false ? 1 : 0, Math.max(0, Math.round(e.durationMs ?? 0)));
}

export function purgeOld(db: Db, retentionDays: number): void {
  const cutoff = dayKey(new Date(Date.now() - retentionDays * 86_400_000));
  db.prepare('DELETE FROM usage WHERE day < ?').run(cutoff);
  db.prepare('DELETE FROM events_daily WHERE day < ?').run(cutoff);
  db.prepare('DELETE FROM feedback_daily WHERE day < ?').run(cutoff);
}
