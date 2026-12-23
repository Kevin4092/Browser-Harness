/**
 * PostgreSQL-Umsetzung der Datenbankschicht (db.ts).
 * Fehlermeldungen nennen nur den Fehlercode: nie Adresse, Zugangsdaten oder Werte aus der Datenbank.
 * TLS richtet sich nach der Verbindungsadresse (sslmode, sslrootcert); hier wird nichts abgeschaltet.
 */
import pg from 'pg';
import type { Db, Param, Sql } from './db.js';
import { MIGRATIONEN } from './db-schema.js';

export interface PostgresOptions {
  url: string;
  /** Eigenes Schema, z. B. wenn die Datenbank mitbenutzt wird; wird bei Bedarf angelegt */
  schema?: string;
  poolMax: number;
}

const GRUND: Record<string, string> = {
  ECONNREFUSED: 'Der Datenbankserver nimmt keine Verbindung an.',
  ENOTFOUND: 'Der Rechnername der Datenbank ist unbekannt.',
  EAI_AGAIN: 'Der Rechnername der Datenbank ist gerade nicht auflösbar.',
  ETIMEDOUT: 'Der Datenbankserver antwortet nicht.',
  ECONNRESET: 'Die Verbindung zur Datenbank wurde getrennt.',
  '28P01': 'Die Anmeldung an der Datenbank wurde abgelehnt (Passwort).',
  '28000': 'Die Anmeldung an der Datenbank wurde abgelehnt.',
  '3D000': 'Die Datenbank gibt es nicht.',
  '42501': 'Dem Datenbankbenutzer fehlen Rechte.',
  '53300': 'Der Datenbankserver hat keine freien Verbindungen.',
  SELF_SIGNED_CERT_IN_CHAIN: 'Das Zertifikat der Datenbank ist nicht vertrauenswürdig (sslrootcert angeben).',
  DEPTH_ZERO_SELF_SIGNED_CERT: 'Das Zertifikat der Datenbank ist selbst signiert (sslrootcert angeben).',
  UNABLE_TO_VERIFY_LEAF_SIGNATURE: 'Das Zertifikat der Datenbank lässt sich nicht prüfen (sslrootcert angeben).',
  ERR_TLS_CERT_ALTNAME_INVALID: 'Das Zertifikat der Datenbank passt nicht zum Rechnernamen.',
};

export class DbFehler extends Error {
  constructor(readonly code: string) {
    super(`${GRUND[code] ?? 'Datenbankfehler.'} (${code})`);
    this.name = 'DbFehler';
  }
}

/** Fremde Fehler auf den Code reduzieren; eigene (aus der Anwendung) unverändert lassen. */
function bereinigt(e: unknown): unknown {
  if (e instanceof DbFehler) return e;
  const x = e as { code?: unknown; message?: string; severity?: unknown };
  if (typeof x?.code === 'string') return new DbFehler(x.code);
  // Meldungen von pg ohne Code
  const m = x?.message ?? '';
  if (/timeout/i.test(m)) return new DbFehler('ETIMEDOUT');
  if (/terminated|not queryable|closed/i.test(m)) return new DbFehler('ECONNRESET');
  if (/SSL/i.test(m)) return new DbFehler('TLS');
  return new DbFehler('unbekannt');
}

/** "?" → "$1", "$2" …; Fragezeichen in Zeichenketten bleiben. */
export function platzhalter(sql: string): string {
  let n = 0;
  return sql.replace(/'[^']*'|\?/g, (m) => (m === '?' ? `$${++n}` : m));
}

// PostgreSQL kennt kein NUL-Zeichen in Texten (SQLite schon)
const wert = (p: Param) => (typeof p === 'string' ? p.replaceAll('\u0000', '') : p instanceof Uint8Array && !Buffer.isBuffer(p) ? Buffer.from(p.buffer, p.byteOffset, p.byteLength) : p);

// BIGINT und NUMERIC (Summen) als Zahl wie bei SQLite; alle Werte hier liegen weit unter 2^53
const types = {
  getTypeParser: ((oid: number, format?: 'text') => (oid === 20 || oid === 1700 ? Number : pg.types.getTypeParser(oid, format))) as typeof pg.types.getTypeParser,
};

function zugriffe(query: (text: string, values: unknown[]) => Promise<pg.QueryResult>): Sql {
  const q = async (sql: string, p: Param[]) => {
    try {
      return await query(platzhalter(sql), p.map(wert));
    } catch (e) {
      throw bereinigt(e);
    }
  };
  return {
    all: async <T>(sql: string, ...p: Param[]) => (await q(sql, p)).rows as T[],
    get: async <T>(sql: string, ...p: Param[]) => (await q(sql, p)).rows[0] as T | undefined,
    run: async (sql, ...p) => ({ changes: (await q(sql, p)).rowCount ?? 0 }),
  };
}

export function openPostgres(o: PostgresOptions): Db {
  if (o.schema && !/^[a-z_][a-z0-9_]{0,62}$/.test(o.schema)) throw new Error('Datenbankschema: nur Kleinbuchstaben, Ziffern und "_".');
  let pool: pg.Pool;
  try {
    pool = new pg.Pool({
      connectionString: o.url,
      max: o.poolMax,
      types,
      connectionTimeoutMillis: 10_000,
      idleTimeoutMillis: 30_000,
      query_timeout: 60_000,
      keepAlive: true,
      application_name: 'browser-harness-gateway',
      ...(o.schema ? { options: `-c search_path=${o.schema}` } : {}),
    });
  } catch {
    throw new Error('Die Verbindungsadresse der Datenbank ist ungültig.');
  }
  // Ohne diese Empfänger beendet eine vom Server getrennte Verbindung den ganzen Prozess. Der Pool ersetzt sie.
  pool.on('error', (e) => console.error('Datenbankverbindung getrennt:', (bereinigt(e) as Error).message));
  pool.on('connect', (client) => client.on('error', () => {}));

  const verbinden = async (): Promise<pg.PoolClient> => {
    try {
      return await pool.connect();
    } catch (e) {
      throw bereinigt(e);
    }
  };

  async function inTransaktion<T>(fn: (t: Sql, client: pg.PoolClient) => Promise<T>, sperre?: string): Promise<T> {
    const client = await verbinden();
    let kaputt = false;
    const t = zugriffe((text, values) => client.query(text, values));
    try {
      await t.run('BEGIN');
      // Sperre bis zum Ende der Transaktion; je Schema getrennt
      if (sperre) await t.run('SELECT pg_advisory_xact_lock(hashtextextended(current_schema() || ?, 0))', `/${sperre}`);
      const out = await fn(t, client);
      await t.run('COMMIT');
      return out;
    } catch (e) {
      await client.query('ROLLBACK').catch(() => (kaputt = true));
      throw e;
    } finally {
      client.release(kaputt);
    }
  }

  /** Nur eine Instanz migriert; die anderen warten auf die Sperre und finden dann alles vor. */
  const migrieren = () =>
    inTransaktion(async (t, client) => {
      await t.run('SET LOCAL statement_timeout = 0');
      await t.run("SELECT pg_advisory_xact_lock(hashtextextended('browser-harness/schema', 0))");
      if (o.schema) await t.run(`CREATE SCHEMA IF NOT EXISTS ${o.schema}`);
      await t.run('CREATE TABLE IF NOT EXISTS schema_version (version BIGINT NOT NULL)');
      const stand = (await t.get<{ v: number | null }>('SELECT MAX(version) AS v FROM schema_version'))!.v ?? 0;
      if (stand > MIGRATIONEN.length) console.warn(`Die Datenbank hat einen neueren Stand (${stand}) als dieses Gateway (${MIGRATIONEN.length}).`);
      for (let i = stand; i < MIGRATIONEN.length; i++) {
        try {
          await client.query(MIGRATIONEN[i]!.postgres);
        } catch (e) {
          throw bereinigt(e);
        }
        await t.run('INSERT INTO schema_version(version) VALUES(?)', i + 1);
      }
    });

  let start: Promise<void> | undefined;
  const bereit = () =>
    (start ??= migrieren().catch((e) => {
      start = undefined;
      throw e;
    }));

  const frei = zugriffe((text, values) => pool.query(text, values));
  return {
    art: 'postgres',
    async all<T>(sql: string, ...p: Param[]) {
      await bereit();
      return frei.all<T>(sql, ...p);
    },
    async get<T>(sql: string, ...p: Param[]) {
      await bereit();
      return frei.get<T>(sql, ...p);
    },
    async run(sql, ...p) {
      await bereit();
      return frei.run(sql, ...p);
    },
    async tx(fn, sperre) {
      await bereit();
      return inTransaktion((t) => fn(t), sperre);
    },
    bereit,
    async close() {
      await start?.catch(() => {});
      if (!pool.ended) await pool.end();
    },
  };
}
