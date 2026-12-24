/**
 * Eingabe-Entwürfe je Sitzung: bleiben bei Sitzungswechsel und Neuladen erhalten.
 * Temporäre Chats werden niemals in localStorage geschrieben.
 */
const STORAGE_KEY = 'bh.drafts.v1';
const MAX_DRAFTS = 25;
const MAX_CHARS = 20_000;

interface StoredDraft {
  text: string;
  updated: number;
}

/** Entwürfe im Arbeitsspeicher (für temporäre Sitzungen oder wenn localStorage gesperrt ist) */
const memoryDrafts = new Map<string, string>();

function readStore(): Record<string, StoredDraft> {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    return parsed as Record<string, StoredDraft>;
  } catch {
    return {};
  }
}

function writeStore(map: Record<string, StoredDraft>): void {
  try {
    if (typeof localStorage === 'undefined') return;
    const entries = Object.entries(map).sort((a, b) => (b[1]?.updated ?? 0) - (a[1]?.updated ?? 0));
    const trimmed = Object.fromEntries(entries.slice(0, MAX_DRAFTS));
    if (!Object.keys(trimmed).length) localStorage.removeItem(STORAGE_KEY);
    else localStorage.setItem(STORAGE_KEY, JSON.stringify(trimmed));
  } catch {
    /* Speicher voll oder blockiert – Arbeitsspeicher reicht dann */
  }
}

export function loadDraft(sessionId: string, temporary = false): string {
  if (!sessionId) return '';
  if (temporary) return memoryDrafts.get(sessionId) ?? '';
  const stored = readStore()[sessionId];
  if (stored && typeof stored.text === 'string') return stored.text;
  return memoryDrafts.get(sessionId) ?? '';
}

export function saveDraft(sessionId: string, text: string, temporary = false): void {
  if (!sessionId) return;
  const trimmed = text.length > MAX_CHARS ? text.slice(0, MAX_CHARS) : text;
  if (temporary) {
    if (trimmed) memoryDrafts.set(sessionId, trimmed);
    else memoryDrafts.delete(sessionId);
    return;
  }
  const map = readStore();
  if (trimmed) {
    memoryDrafts.set(sessionId, trimmed);
    map[sessionId] = { text: trimmed, updated: Date.now() };
  } else {
    memoryDrafts.delete(sessionId);
    delete map[sessionId];
  }
  writeStore(map);
}

export function clearDraft(sessionId: string): void {
  if (!sessionId) return;
  memoryDrafts.delete(sessionId);
  const map = readStore();
  if (sessionId in map) {
    delete map[sessionId];
    writeStore(map);
  }
}
