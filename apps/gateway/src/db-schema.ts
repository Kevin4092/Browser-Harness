/**
 * Datenbankschema, versioniert. Änderungen kommen als neuer Eintrag ans Ende von MIGRATIONEN (nie alte Einträge
 * ändern), immer für beide Datenbanken. Die erste Stufe nutzt "IF NOT EXISTS", damit bestehende gateway.db-Dateien
 * unverändert übernommen werden.
 */
export interface Migration {
  sqlite: string;
  postgres: string;
}

const SQLITE_1 = `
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
`;

// Zahlen (Zeiten in Millisekunden, Zähler) sind BIGINT. COLLATE "C" sortiert wie SQLite.
const POSTGRES_1 = `
  CREATE TABLE kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated BIGINT NOT NULL);
  CREATE TABLE user_data (
    user_id TEXT NOT NULL, key TEXT NOT NULL, value TEXT NOT NULL, updated BIGINT NOT NULL,
    PRIMARY KEY (user_id, key)
  );
  CREATE TABLE assistants (
    id TEXT PRIMARY KEY, owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, department TEXT NOT NULL DEFAULT '',
    visibility TEXT NOT NULL, data TEXT NOT NULL, created BIGINT NOT NULL, updated BIGINT NOT NULL
  );
  CREATE INDEX assistants_owner ON assistants(owner_id);
  CREATE TABLE users_dir (id TEXT PRIMARY KEY, name TEXT COLLATE "C" NOT NULL, department TEXT NOT NULL DEFAULT '', last_seen BIGINT NOT NULL);
  CREATE TABLE kb (
    id TEXT PRIMARY KEY, name TEXT COLLATE "C" NOT NULL, description TEXT NOT NULL DEFAULT '',
    owner_id TEXT NOT NULL, owner_name TEXT NOT NULL, visibility TEXT NOT NULL, department TEXT NOT NULL DEFAULT '',
    default_role TEXT NOT NULL DEFAULT 'reader', created BIGINT NOT NULL, updated BIGINT NOT NULL
  );
  CREATE TABLE kb_members (base_id TEXT NOT NULL, user_id TEXT NOT NULL, name TEXT COLLATE "C" NOT NULL DEFAULT '', role TEXT NOT NULL, PRIMARY KEY (base_id, user_id));
  CREATE INDEX kb_members_user ON kb_members(user_id);
  CREATE TABLE kb_entries (
    id TEXT PRIMARY KEY, base_id TEXT NOT NULL, title TEXT NOT NULL, content TEXT NOT NULL, tags TEXT NOT NULL DEFAULT '[]',
    source TEXT, author_id TEXT NOT NULL, author_name TEXT NOT NULL, created BIGINT NOT NULL, updated BIGINT NOT NULL
  );
  CREATE INDEX kb_entries_base ON kb_entries(base_id);
  -- Volltextindex: der Text ist wie bei SQLite vorab gefaltet und in Wörter zerlegt (knowledge-search.ts),
  -- deshalb die Konfiguration 'simple' (keine zweite Stammformbildung, keine Stoppwörter).
  CREATE TABLE kb_fts (entry_id TEXT PRIMARY KEY, base_id TEXT NOT NULL, doc tsvector NOT NULL);
  CREATE INDEX kb_fts_doc ON kb_fts USING gin(doc);
  CREATE INDEX kb_fts_base ON kb_fts(base_id);
  CREATE TABLE kb_chunks (
    entry_id TEXT NOT NULL, base_id TEXT NOT NULL, idx BIGINT NOT NULL, start BIGINT NOT NULL, len BIGINT NOT NULL, vec BYTEA NOT NULL,
    PRIMARY KEY (entry_id, idx)
  );
  CREATE INDEX kb_chunks_base ON kb_chunks(base_id);
  CREATE TABLE usage (
    day TEXT COLLATE "C" NOT NULL, user_id TEXT NOT NULL, model TEXT COLLATE "C" NOT NULL, department TEXT NOT NULL DEFAULT '',
    requests BIGINT NOT NULL DEFAULT 0, prompt_tokens BIGINT NOT NULL DEFAULT 0, completion_tokens BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, user_id, model)
  );
  CREATE TABLE events_daily (
    day TEXT COLLATE "C" NOT NULL, type TEXT COLLATE "C" NOT NULL, tool TEXT COLLATE "C" NOT NULL DEFAULT '',
    count BIGINT NOT NULL DEFAULT 0, errors BIGINT NOT NULL DEFAULT 0, total_ms BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, type, tool)
  );
  CREATE TABLE feedback_daily (
    day TEXT COLLATE "C" NOT NULL, model TEXT COLLATE "C" NOT NULL, rating TEXT COLLATE "C" NOT NULL, reason TEXT COLLATE "C" NOT NULL DEFAULT '',
    count BIGINT NOT NULL DEFAULT 0,
    PRIMARY KEY (day, model, rating, reason)
  );
  -- rowid: Reihenfolge des Eingangs wie bei SQLite
  CREATE TABLE feedback_cases (
    rowid BIGINT GENERATED ALWAYS AS IDENTITY,
    id TEXT PRIMARY KEY, day TEXT COLLATE "C" NOT NULL, model TEXT NOT NULL, rating TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '',
    question TEXT NOT NULL, answer TEXT NOT NULL, tools TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'neu'
  );
  CREATE INDEX feedback_cases_day ON feedback_cases(day);
  CREATE TABLE office_templates (
    id TEXT PRIMARY KEY, name TEXT NOT NULL, kind TEXT NOT NULL, ext TEXT NOT NULL, description TEXT NOT NULL DEFAULT '',
    standard BIGINT NOT NULL DEFAULT 0, size BIGINT NOT NULL, data BYTEA NOT NULL, updated BIGINT NOT NULL,
    UNIQUE (kind, name)
  );
`;

export const MIGRATIONEN: Migration[] = [{ sqlite: SQLITE_1, postgres: POSTGRES_1 }];
