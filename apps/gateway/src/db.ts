/**
 * Persistenz: eingebautes node:sqlite (Vorgabe) oder PostgreSQL (db-postgres.ts) hinter derselben schmalen,
 * asynchronen Schicht. Speichert nur Metadaten und Nutzerdaten, keine Gesprächsinhalte.
 *
 * SQL wird mit "?" als Platzhalter geschrieben; Werte gehen immer als Parameter mit.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { openPostgres, type PostgresOptions } from './db-postgres.js';
import { MIGRATIONEN } from './db-schema.js';

export type Param = string | number | null | Uint8Array;

export interface Sql {
  all<T = Record<string, unknown>>(sql: string, ...params: Param[]): Promise<T[]>;
  get<T = Record<string, unknown>>(sql: string, ...params: Param[]): Promise<T | undefined>;
  run(sql: string, ...params: Param[]): Promise<{ changes: number }>;
}

export interface Db extends Sql {
  readonly art: 'sqlite' | 'postgres';
  /**
   * Führt fn als Transaktion aus. Innerhalb von fn ausschließlich das übergebene `t` benutzen (ein Zugriff über
   * die Datenbank selbst würde bei SQLite auf das Ende der Transaktion warten, also nie zurückkehren).
   * sperre: Transaktionen mit demselben Namen laufen nacheinander, auch über mehrere Instanzen hinweg
   * (für "lesen, prüfen, schreiben"). SQLite führt ohnehin nur eine Transaktion gleichzeitig aus.
   */
  tx<T>(fn: (t: Sql) => Promise<T>, sperre?: string): Promise<T>;
  /** Verbindet und bringt das Schema auf den Stand; nach einem Fehler beim nächsten Aufruf erneut. */
  bereit(): Promise<void>;
  close(): Promise<void>;
}

export function dayKey(d = new Date()): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** Ohne `postgres` die SQLite-Datei gateway.db im Datenordner. */
export function openDb(dataDir: string, postgres?: PostgresOptions): Db {
  return postgres ? openPostgres(postgres) : openSqlite(dataDir);
}

function openSqlite(dataDir: string): Db {
  let file = ':memory:';
  if (dataDir !== ':memory:') {
    fs.mkdirSync(dataDir, { recursive: true });
    file = path.join(dataDir, 'gateway.db');
  }
  const db = new DatabaseSync(file);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;');
  migrateSqlite(db);

  const direkt: Sql = {
    all: async <T>(sql: string, ...p: Param[]) => db.prepare(sql).all(...p) as T[],
    get: async <T>(sql: string, ...p: Param[]) => db.prepare(sql).get(...p) as T | undefined,
    run: async (sql, ...p) => ({ changes: Number(db.prepare(sql).run(...p).changes) }),
  };
  // Es gibt nur eine Verbindung: Solange eine Transaktion offen ist, warten alle anderen Zugriffe,
  // sonst gerieten sie in die fremde Transaktion (und würden mit ihr zurückgerollt).
  let offen: Promise<void> | undefined;
  let zu = false;
  return {
    art: 'sqlite',
    async all<T>(sql: string, ...p: Param[]) {
      while (offen) await offen;
      return direkt.all<T>(sql, ...p);
    },
    async get<T>(sql: string, ...p: Param[]) {
      while (offen) await offen;
      return direkt.get<T>(sql, ...p);
    },
    async run(sql, ...p) {
      while (offen) await offen;
      return direkt.run(sql, ...p);
    },
    async tx(fn) {
      while (offen) await offen;
      // Ab hier ohne await, bis die Sperre gesetzt ist
      let fertig!: () => void;
      offen = new Promise<void>((r) => (fertig = r));
      try {
        db.exec('BEGIN IMMEDIATE');
        try {
          const out = await fn(direkt);
          db.exec('COMMIT');
          return out;
        } catch (e) {
          db.exec('ROLLBACK');
          throw e;
        }
      } finally {
        offen = undefined;
        fertig();
      }
    },
    bereit: async () => {},
    async close() {
      while (offen) await offen;
      if (!zu) db.close();
      zu = true;
    },
  };
}

/** Stand in PRAGMA user_version; legt keine zusätzliche Tabelle an. */
function migrateSqlite(db: DatabaseSync): void {
  const version = () => Number((db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
  if (version() >= MIGRATIONEN.length) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    for (let i = version(); i < MIGRATIONEN.length; i++) db.exec(MIGRATIONEN[i]!.sqlite);
    db.exec(`PRAGMA user_version = ${MIGRATIONEN.length}`);
    db.exec('COMMIT');
  } catch (e) {
    db.exec('ROLLBACK');
    throw e;
  }
}

export async function kvGet<T>(db: Sql, key: string): Promise<T | undefined> {
  const row = await db.get<{ value: string }>('SELECT value FROM kv WHERE key = ?', key);
  if (!row) return undefined;
  try {
    return JSON.parse(row.value) as T;
  } catch {
    return undefined;
  }
}

export async function kvSet(db: Sql, key: string, value: unknown): Promise<void> {
  await db.run(
    'INSERT INTO kv(key,value,updated) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated=excluded.updated',
    key,
    JSON.stringify(value),
    Date.now(),
  );
}

export async function tokensUsedToday(db: Sql, userId: string): Promise<number> {
  const row = await db.get<{ n: number }>('SELECT COALESCE(SUM(prompt_tokens + completion_tokens), 0) AS n FROM usage WHERE day = ? AND user_id = ?', dayKey(), userId);
  return Number(row!.n);
}

// Zähler werden in einer Anweisung erhöht und bleiben damit auch bei mehreren Instanzen richtig.
export async function recordUsage(db: Sql, e: { userId: string; department: string; model: string; promptTokens: number; completionTokens: number }): Promise<void> {
  await db.run(
    `INSERT INTO usage(day,user_id,model,department,requests,prompt_tokens,completion_tokens) VALUES(?,?,?,?,1,?,?)
     ON CONFLICT(day,user_id,model) DO UPDATE SET requests=usage.requests+1, department=excluded.department,
       prompt_tokens=usage.prompt_tokens+excluded.prompt_tokens, completion_tokens=usage.completion_tokens+excluded.completion_tokens`,
    dayKey(),
    e.userId,
    e.model,
    e.department,
    Math.round(e.promptTokens),
    Math.round(e.completionTokens),
  );
}

export async function recordEvent(db: Sql, e: { type: string; tool?: string; ok?: boolean; durationMs?: number }): Promise<void> {
  await db.run(
    `INSERT INTO events_daily(day,type,tool,count,errors,total_ms) VALUES(?,?,?,1,?,?)
     ON CONFLICT(day,type,tool) DO UPDATE SET count=events_daily.count+1, errors=events_daily.errors+excluded.errors, total_ms=events_daily.total_ms+excluded.total_ms`,
    dayKey(),
    e.type,
    e.tool ?? '',
    e.ok === false ? 1 : 0,
    Math.max(0, Math.round(e.durationMs ?? 0)),
  );
}

export async function purgeOld(db: Sql, retentionDays: number): Promise<void> {
  const cutoff = dayKey(new Date(Date.now() - retentionDays * 86_400_000));
  await db.run('DELETE FROM usage WHERE day < ?', cutoff);
  await db.run('DELETE FROM events_daily WHERE day < ?', cutoff);
  await db.run('DELETE FROM feedback_daily WHERE day < ?', cutoff);
}
