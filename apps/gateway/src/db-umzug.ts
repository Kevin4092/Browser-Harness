/**
 * Übernimmt eine bestehende gateway.db nach PostgreSQL:
 *   BH_DATABASE_URL=postgres://… tsx apps/gateway/src/db-umzug.ts [Pfad zur gateway.db]
 * Die Quelle wird nur gelesen. Ist das Ziel nicht leer oder stimmen am Ende die Zeilenzahlen nicht,
 * ändert sich nichts (alles läuft in einer Transaktion). Das Gateway dabei anhalten.
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { fileURLToPath } from 'node:url';
import { loadConfig } from './config.js';
import { openDb, type Db, type Param } from './db.js';
import { MIGRATIONEN } from './db-schema.js';
import { ftsIndex, type IndexedEntry } from './knowledge-search.js';

/** Alle Tabellen außer dem Volltextindex; der wird aus den Einträgen neu aufgebaut. */
export const TABELLEN = ['kv', 'user_data', 'assistants', 'users_dir', 'kb', 'kb_members', 'kb_entries', 'kb_chunks', 'usage', 'events_daily', 'feedback_daily', 'feedback_cases', 'office_templates'];

export async function umziehen(quellDatei: string, ziel: Db): Promise<Record<string, number>> {
  if (ziel.art !== 'postgres') throw new Error('Das Ziel muss PostgreSQL sein (BH_DATABASE_URL).');
  if (!fs.existsSync(quellDatei)) throw new Error(`Quelle ${quellDatei} nicht gefunden.`);
  const quelle = new DatabaseSync(quellDatei, { readOnly: true });
  try {
    const version = Number((quelle.prepare('PRAGMA user_version').get() as { user_version: number }).user_version);
    if (version > MIGRATIONEN.length) throw new Error('Die Quelle stammt von einer neueren Gateway-Version.');
    // Ein Lesestand für alle Tabellen
    quelle.exec('BEGIN');
    const vorhanden = new Set((quelle.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
    if (!vorhanden.has('kv')) throw new Error('Das ist keine Datenbank des Gateways.');

    return await ziel.tx(async (t) => {
      await t.run(`LOCK TABLE ${TABELLEN.join(', ')}, kb_fts IN EXCLUSIVE MODE`);
      const zahl = async (table: string) => (await t.get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${table}`))!.n;
      for (const table of [...TABELLEN, 'kb_fts']) {
        if (await zahl(table)) throw new Error(`Das Ziel ist nicht leer (Tabelle ${table}). Es wurde nichts übernommen.`);
      }
      const zeilen: Record<string, number> = {};
      for (const table of TABELLEN) {
        zeilen[table] = 0;
        if (!vorhanden.has(table)) continue;
        // Reihenfolge des Eingangs behalten (feedback_cases wird danach sortiert)
        for (const row of quelle.prepare(`SELECT * FROM ${table} ORDER BY rowid`).iterate() as Iterable<Record<string, Param>>) {
          const spalten = Object.keys(row);
          await t.run(`INSERT INTO ${table}(${spalten.join(',')}) VALUES(${spalten.map(() => '?').join(',')})`, ...spalten.map((s) => row[s]!));
          zeilen[table]++;
          if (table === 'kb_entries') await ftsIndex(t, 'postgres', row as unknown as IndexedEntry);
        }
      }
      for (const table of TABELLEN) {
        const soll = vorhanden.has(table) ? Number((quelle.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n) : 0;
        const ist = await zahl(table);
        if (ist !== soll) throw new Error(`Zeilenzahl von ${table} weicht ab (Quelle ${soll}, Ziel ${ist}). Es wurde nichts übernommen.`);
      }
      if ((await zahl('kb_fts')) !== zeilen.kb_entries) throw new Error('Der Volltextindex ist unvollständig. Es wurde nichts übernommen.');
      return zeilen;
    }, 'umzug');
  } finally {
    quelle.close();
  }
}

async function main(): Promise<void> {
  const config = loadConfig();
  if (!config.database) throw new Error('BH_DATABASE_URL (oder "database.url") fehlt.');
  const quelle = path.resolve(process.argv[2] ?? path.join(config.dataDir, 'gateway.db'));
  const ziel = openDb(config.dataDir, config.database);
  try {
    const zeilen = await umziehen(quelle, ziel);
    for (const [table, n] of Object.entries(zeilen)) console.log(`  ${table.padEnd(18)} ${n}`);
    console.log('Übernahme abgeschlossen, Zeilenzahlen stimmen überein.');
  } finally {
    await ziel.close();
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch((e) => {
    console.error(`Übernahme fehlgeschlagen: ${(e as Error).message}`);
    process.exit(1);
  });
}
