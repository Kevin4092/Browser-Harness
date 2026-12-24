/**
 * Warteschlange fürs Hochladen in Wissenssammlungen. Läuft unabhängig von der geöffneten Ansicht weiter, eine Datei nach
 * der anderen. Ohne Zugriff auf den AppController (der liefert `UploadHost`), damit alles in Node testbar ist.
 */
import { fileKey, splitDocument, type FilePart, type ReadDocument } from './knowledge-files';

export type UploadStatus = 'waiting' | 'reading' | 'saving' | 'done' | 'exists' | 'failed';

export interface KnowledgeUpload {
  id: string;
  baseId: string;
  name: string;
  status: UploadStatus;
  /** Texterkennung: Seite done von total */
  ocr?: { done: number; total: number };
  /** Fehler oder Hinweise */
  detail?: string;
  /** Zahl der Einträge, wenn fertig */
  entries?: number;
}

export interface UploadHost {
  get(): KnowledgeUpload[];
  set(list: KnowledgeUpload[]): void;
  /** Namen der Dateien, die es in der Sammlung schon gibt */
  existing(baseId: string): Promise<string[]>;
  read(id: string, file: File, signal: AbortSignal): Promise<ReadDocument>;
  /** 'exists': gibt es schon, nichts gespeichert */
  save(baseId: string, input: { name: string; entries: FilePart[]; replace: boolean }, signal: AbortSignal): Promise<'saved' | 'exists'>;
  /** Eine Datei ist angekommen */
  saved(baseId: string): void;
}

export const isActive = (u: KnowledgeUpload): boolean => u.status === 'waiting' || u.status === 'reading' || u.status === 'saving';

let seq = 0;

export class KnowledgeUploader {
  private files = new Map<string, { file: File; replace: boolean }>();
  private current: { id: string; abort: AbortController } | null = null;

  constructor(private host: UploadHost) {}

  async add(baseId: string, files: File[], rejected: { name: string; reason: string }[] = []): Promise<void> {
    if (!files.length && !rejected.length) return;
    // Nicht erreichbar: Dann merkt es das Gateway beim Speichern
    const there = new Set((files.length ? await this.host.existing(baseId).catch(() => []) : []).map(fileKey));
    const list = this.host.get();
    const queued = new Set(list.filter((u) => u.baseId === baseId && (isActive(u) || u.status === 'exists')).map((u) => u.name));
    const fresh: KnowledgeUpload[] = rejected.map((r) => ({ id: this.id(), baseId, name: r.name, status: 'failed', detail: r.reason }));
    for (const file of files) {
      const name = fileKey(file.name);
      const id = this.id();
      if (queued.has(name)) {
        fresh.push({ id, baseId, name, status: 'failed', detail: 'Eine Datei mit diesem Namen ist schon in der Liste.' });
        continue;
      }
      queued.add(name);
      this.files.set(id, { file, replace: false });
      fresh.push({ id, baseId, name, status: there.has(name) ? 'exists' : 'waiting' });
    }
    // Frühere Ergebnisse derselben Dateien sind überholt
    const names = new Set(fresh.map((u) => u.name));
    this.host.set([...this.host.get().filter((u) => u.baseId !== baseId || isActive(u) || u.status === 'exists' || !names.has(u.name)), ...fresh]);
    void this.run();
  }

  /** Vorhandene Datei durch die neue ersetzen */
  replace(ids: string[]): void {
    for (const id of ids) {
      const f = this.files.get(id);
      if (!f) continue;
      f.replace = true;
      this.patch(id, { status: 'waiting' });
    }
    void this.run();
  }

  /** Aus der Liste nehmen; läuft die Datei gerade, wird sie abgebrochen */
  remove(ids: string[]): void {
    const gone = new Set(ids);
    for (const id of ids) this.files.delete(id);
    this.host.set(this.host.get().filter((u) => !gone.has(u.id)));
    if (this.current && gone.has(this.current.id)) this.current.abort.abort();
  }

  progress(id: string, done: number, total: number): void {
    this.patch(id, { ocr: { done, total } });
  }

  private id(): string {
    return `ku${++seq}`;
  }

  private patch(id: string, p: Partial<KnowledgeUpload>): void {
    this.host.set(this.host.get().map((u) => (u.id === id ? { ...u, ...p } : u)));
  }

  private async run(): Promise<void> {
    if (this.current) return;
    for (let next = this.next(); next; next = this.next()) {
      const abort = new AbortController();
      this.current = { id: next.id, abort };
      try {
        await this.one(next, abort.signal);
      } catch (e) {
        // Abgebrochene sind schon aus der Liste, patch findet sie dann nicht mehr
        this.patch(next.id, { status: 'failed', ocr: undefined, detail: (e as Error).message || 'Das hat nicht geklappt.' });
        this.files.delete(next.id);
        // Kam der Abbruch erst beim Speichern, kann die Datei trotzdem angekommen sein
        if (abort.signal.aborted) this.host.saved(next.baseId);
      }
      this.current = null;
    }
  }

  private next(): KnowledgeUpload | undefined {
    return this.host.get().find((u) => u.status === 'waiting');
  }

  private async one(u: KnowledgeUpload, signal: AbortSignal): Promise<void> {
    const f = this.files.get(u.id);
    if (!f) throw new Error('Die Datei ist nicht mehr da. Wähl sie noch einmal aus.');
    this.patch(u.id, { status: 'reading', detail: undefined });
    const doc = await this.host.read(u.id, f.file, signal);
    signal.throwIfAborted();
    this.patch(u.id, { status: 'saving', ocr: undefined });
    const entries = splitDocument(u.name, doc);
    if ((await this.host.save(u.baseId, { name: u.name, entries, replace: f.replace }, signal)) === 'exists') {
      this.patch(u.id, { status: 'exists' });
      return;
    }
    this.files.delete(u.id);
    this.patch(u.id, { status: 'done', entries: entries.length, detail: doc.notes.join(' ') || undefined });
    this.host.saved(u.baseId);
  }
}

/** Rechte Spalte einer Zeile */
export function statusText(u: KnowledgeUpload): string {
  switch (u.status) {
    case 'waiting':
      return 'Wartet';
    case 'reading':
      return u.ocr ? `Text wird erkannt, Seite ${u.ocr.done} von ${u.ocr.total}` : 'Wird gelesen …';
    case 'saving':
      return 'Wird gespeichert …';
    case 'exists':
      return 'Gibt es schon';
    case 'failed':
      return 'Nicht übernommen';
    case 'done':
      return u.entries === 1 ? 'Übernommen' : `Übernommen, ${u.entries} Einträge`;
  }
}
