/**
 * Sitzung weitergeben: Export als Sitzungsdatei oder Markdown, Import mit Dateiauswahl.
 * Alles bleibt im Browser – nichts geht über das Gateway.
 */
import { SESSION_FILE_ERRORS, SESSION_FILE_MAX_BYTES, sessionFileName } from '../../agent/features/session-file';
import { app } from '../app';
import { IDLE, sessionFromSnapshot } from '../conversation';

export type ShareFormat = 'session' | 'markdown';

export const IMPORT_NOTICE = 'Importiert. Die Dateien, um die es geht, liegen nicht automatisch in deinem Ordner.';

function download(name: string, text: string, type: string): void {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

function titleOf(sessionId: string | undefined): string {
  const s = app.state;
  if (!sessionId || sessionId === s.session.id) return s.session.title;
  return s.sessions.find((m) => m.id === sessionId)?.title ?? 'Sitzung';
}

/** Sitzung als Datei herunterladen (ohne sessionId: die aktuelle) */
export async function shareSession(sessionId: string | undefined, format: ShareFormat, withSteps: boolean): Promise<void> {
  if (format === 'markdown') {
    await app.exportConversation(sessionId);
    return;
  }
  const json = await app.feature.call('exportSession', sessionId ? { id: sessionId, withSteps } : { withSteps });
  const name = sessionFileName(titleOf(sessionId));
  download(name, json, 'application/json;charset=utf-8');
  app.notice(`Sitzung als „${name}“ heruntergeladen.`);
}

/** Dateiauswahl; null bei Abbruch */
function pickFile(): Promise<File | null> {
  return new Promise((resolve) => {
    const input = document.createElement('input');
    input.type = 'file';
    input.accept = '.json,application/json';
    input.addEventListener('change', () => resolve(input.files?.[0] ?? null), { once: true });
    input.addEventListener('cancel', () => resolve(null), { once: true });
    input.click();
  });
}

/** Dateiauswahl öffnen und die gewählte Sitzungsdatei importieren (Seitenleiste, Palette) */
export async function importSessionFile(): Promise<void> {
  if (app.state.live.running) throw new Error('Bitte warte, bis die aktuelle Aufgabe fertig ist, oder brich sie ab.');
  const file = await pickFile();
  if (!file) return;
  // Größe vor dem Lesen prüfen, damit eine riesige Datei gar nicht erst geladen wird
  if (file.size > SESSION_FILE_MAX_BYTES) throw new Error(SESSION_FILE_ERRORS.tooBig);
  const json = await file.text();
  const snap = await app.feature.call('importSession', { json });
  app.feature.set({ session: sessionFromSnapshot(snap), live: { ...IDLE }, notices: [], changed: {}, outbox: [] });
  await app.closeViews();
  app.go('work');
  app.notice(IMPORT_NOTICE);
}
