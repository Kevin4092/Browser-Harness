import { basename, dirname, type FileStat, type FileSystem, FsError, type FsGuard, type FsOp, GuardedFs, InterceptFs, joinPath, MountFs, normalizePath, ReadOnlyFs, splitPath } from '@bh/fs';

export type CheckpointEntry =
  | { id: string; turn: number; time: number; kind: 'content'; path: string; existed: boolean; backedUp: boolean }
  | { id: string; turn: number; time: number; kind: 'move'; from: string; to: string };

/** Speicher für Sicherungskopien (Web: OPFS/IndexedDB, Tests: Arbeitsspeicher). */
export interface CheckpointStore {
  put(entry: CheckpointEntry, data: Uint8Array | null): Promise<void>;
  list(): Promise<CheckpointEntry[]>;
  get(id: string): Promise<Uint8Array | null>;
  /** Entfernt alle Einträge ab diesem Zug (inklusive) */
  deleteFrom(turn: number): Promise<void>;
}

export class MemoryCheckpointStore implements CheckpointStore {
  private entries: CheckpointEntry[] = [];
  private data = new Map<string, Uint8Array | null>();
  async put(entry: CheckpointEntry, data: Uint8Array | null) {
    this.entries.push(entry);
    this.data.set(entry.id, data);
  }
  async list() {
    return [...this.entries];
  }
  async get(id: string) {
    return this.data.get(id) ?? null;
  }
  async deleteFrom(turn: number) {
    for (const e of this.entries.filter((x) => x.turn >= turn)) this.data.delete(e.id);
    this.entries = this.entries.filter((e) => e.turn < turn);
  }
}

export interface WorkspaceOptions {
  /** Ordnername für gelöschte Dateien */
  trashDir?: string;
  /** Größere Dateien werden nicht gesichert (Standard 100 MB) */
  maxBackupBytes?: number;
  onChange?: (paths: string[]) => void;
}

let seq = 0;
const newId = () => `cp_${Date.now().toString(36)}_${(seq++).toString(36)}`;

/**
 * Alle schreibenden Zugriffe der Werkzeuge laufen hierüber:
 * Sicherung vor dem Schreiben (Checkpoints), Papierkorb statt Löschen,
 * Erkennung von Änderungen durch andere Programme seit dem letzten Lesen.
 */
export class Workspace {
  /** Aktueller Zug = Index der Nutzernachricht, zu der Änderungen gehören */
  turn = 0;
  private backedUp = new Set<string>();
  private readState = new Map<string, { mtime: number; size: number }>();
  readonly trashDir: string;
  private maxBackupBytes: number;
  private readOnlyView?: FileSystem;
  private interceptView?: FileSystem;
  private currentChanges: { path: string; change: 'created' | 'modified' | 'deleted' }[] = [];
  private guard?: FsGuard;
  private views = new Map<string, Workspace>();

  constructor(
    public readonly fs: FileSystem,
    public readonly store: CheckpointStore = new MemoryCheckpointStore(),
    private opts: WorkspaceOptions = {},
  ) {
    this.trashDir = opts.trashDir ?? '.papierkorb';
    this.maxBackupBytes = opts.maxBackupBytes ?? 100 * 1024 * 1024;
  }

  /**
   * Sicht mit Richtlinien und Regeln für die Werkzeuge; Sicherungen und Lesestatus bleiben gemeinsam.
   * Gleicher `key` = dieselbe Sicht, damit die Python-Sandbox nicht jedes Mal alles neu spiegelt.
   */
  guarded(guard: FsGuard, key = ''): Workspace {
    const known = this.views.get(key);
    if (known) {
      known.guard = guard;
      return known;
    }
    if (this.views.size > 20) this.views.clear();
    const view = Object.create(this) as Workspace;
    view.readOnlyView = view.interceptView = undefined;
    view.currentChanges = [];
    view.guard = guard;
    this.views.set(key, view);
    return view;
  }

  private allow(path: string, op: FsOp): void {
    const reason = this.guard?.denied(normalizePath(path), op);
    if (reason) throw new FsError('EACCES', reason);
  }

  /** Verschieben und Löschen betrifft alles darunter; danach griffe der Schutz am alten Ort nicht mehr */
  private async allowTree(path: string): Promise<void> {
    if (!this.guard) return;
    for (const op of ['read', 'destructive'] as const) this.allow(path, op);
    if ((await this.fs.stat(path))?.kind !== 'directory') return;
    for await (const e of this.fs.walk(path, { includeDirectories: true, ignoreNames: [] })) {
      for (const op of ['read', 'destructive'] as const) {
        const reason = this.guard.denied(e.path, op);
        if (reason) throw new FsError('EACCES', `${path} enthält geschützte Dateien. ${reason}`);
      }
    }
  }

  setTurn(turn: number): void {
    if (turn !== this.turn) this.backedUp.clear();
    this.turn = turn;
  }

  // ───────────── Lesestatus ─────────────

  markRead(stat: FileStat): void {
    this.readState.set(normalizePath(stat.path), { mtime: stat.mtime, size: stat.size });
  }

  wasRead(path: string): boolean {
    return this.readState.has(normalizePath(path));
  }

  /** Fehlertext, falls die Datei seit dem Lesen von außen geändert wurde */
  async staleReason(path: string): Promise<string | null> {
    const p = normalizePath(path);
    const known = this.readState.get(p);
    if (!known) return null;
    const st = await this.fs.stat(p);
    if (!st) return null;
    if (st.mtime && known.mtime && (st.mtime !== known.mtime || st.size !== known.size)) {
      return `Die Datei ${p} wurde seit dem letzten Lesen verändert (vermutlich vom Nutzer oder einem anderen Programm). Bitte zuerst erneut lesen.`;
    }
    return null;
  }

  // ───────────── Schreiben ─────────────

  private async backup(path: string): Promise<void> {
    const p = normalizePath(path);
    const key = `${this.turn}:${p}`;
    if (this.backedUp.has(key)) return;
    this.backedUp.add(key);
    const st = await this.fs.stat(p);
    if (st?.kind === 'directory') return;
    const entry: CheckpointEntry = { id: newId(), turn: this.turn, time: Date.now(), kind: 'content', path: p, existed: !!st, backedUp: true };
    if (st && st.size > this.maxBackupBytes) {
      entry.backedUp = false;
      await this.store.put(entry, null);
      return;
    }
    await this.store.put(entry, st ? await this.fs.readFile(p) : null);
  }

  /** @param known false, wenn das Modell den Inhalt nicht kennt (Kopie, entpackte Datei): vor dem Ändern ist dann Read nötig */
  async write(path: string, data: Uint8Array | string, known = true): Promise<void> {
    const p = normalizePath(path);
    this.allow(p, 'write');
    await this.backup(p);
    await this.fs.writeFile(p, data);
    const st = await this.fs.stat(p);
    if (st && known) this.markRead(st);
    else this.readState.delete(p);
    this.opts.onChange?.([p]);
  }

  /** Vom Nutzer selbst geändert (Office-Editor): gehört zu keinem Zug und bleibt beim Zurückspulen; das Modell muss neu lesen */
  async writeByUser(path: string, data: Uint8Array): Promise<void> {
    const p = normalizePath(path);
    await this.fs.writeFile(p, data);
    this.opts.onChange?.([p]);
  }

  async mkdir(path: string): Promise<void> {
    this.allow(path, 'write');
    await this.fs.mkdir(path);
    this.opts.onChange?.([normalizePath(path)]);
  }

  async move(from: string, to: string): Promise<void> {
    const f = normalizePath(from);
    const t = normalizePath(to);
    this.allow(t, 'write');
    await this.allowTree(f);
    await this.moveUnchecked(f, t);
  }

  private async moveUnchecked(f: string, t: string): Promise<void> {
    await this.fs.move(f, t);
    await this.store.put({ id: newId(), turn: this.turn, time: Date.now(), kind: 'move', from: f, to: t }, null);
    // Nach einem Verschieben muss ein erneutes Schreiben wieder gesichert werden
    this.backedUp.delete(`${this.turn}:${f}`);
    this.backedUp.delete(`${this.turn}:${t}`);
    const rs = this.readState.get(f);
    if (rs) {
      this.readState.delete(f);
      this.readState.set(t, rs);
    }
    this.opts.onChange?.([f, t]);
  }

  /** Der Papierkorb liegt im selben Arbeitsordner wie die Datei. */
  private trashRoot(path: string): string {
    if (this.fs instanceof MountFs && this.fs.size > 1) {
      const [head] = splitPath(path);
      return joinPath(head ?? '', this.trashDir);
    }
    return this.trashDir;
  }

  /** Verschiebt in den Papierkorb und liefert die neuen Pfade. */
  async trash(paths: string[]): Promise<{ from: string; to: string }[]> {
    const stamp = new Date().toISOString().replace(/[:T]/g, '-').slice(0, 19);
    const out: { from: string; to: string }[] = [];
    for (const raw of paths) {
      const p = normalizePath(raw);
      if (!(await this.fs.stat(p))) throw new FsError('ENOENT', `Nicht gefunden: ${p}`);
      const root = this.trashRoot(p);
      if (p === root || p.startsWith(root + '/')) throw new FsError('EINVAL', 'Dateien im Papierkorb können nur vom Nutzer endgültig gelöscht werden.');
      await this.allowTree(p);
      const rel = this.fs instanceof MountFs && this.fs.size > 1 ? splitPath(p).slice(1).join('/') : p;
      let target = joinPath(root, stamp, rel);
      let i = 2;
      while (await this.fs.stat(target)) target = joinPath(root, stamp, `${dirname(rel)}/${i++}_${basename(rel)}`);
      await this.moveUnchecked(p, target);
      out.push({ from: p, to: target });
    }
    return out;
  }

  /**
   * Dateisystem-Sicht für Python/Shell: Schreiben wird gesichert,
   * Löschen landet im Papierkorb. Liefert außerdem die Liste der Änderungen.
   */
  asFileSystem(readOnly = false): { fs: FileSystem; changes: { path: string; change: 'created' | 'modified' | 'deleted' }[] } {
    // Dieselbe Hülle wiederverwenden: die Python-Sandbox spiegelt pro Dateisystem-Objekt inkrementell.
    const changes: { path: string; change: 'created' | 'modified' | 'deleted' }[] = [];
    this.currentChanges = changes;
    const base = () => (this.guard ? new GuardedFs(this.fs, () => this.guard!) : this.fs);
    if (readOnly) return { fs: (this.readOnlyView ??= new ReadOnlyFs(base())), changes };
    this.interceptView ??= new InterceptFs(base(), {
      writeFile: async (path, data) => {
        const existed = !!(await this.fs.stat(path));
        await this.write(path, data);
        this.currentChanges.push({ path: normalizePath(path), change: existed ? 'modified' : 'created' });
      },
      mkdir: (path) => this.mkdir(path),
      remove: async (path) => {
        const st = await this.fs.stat(path);
        if (!st) return;
        await this.trash([path]);
        this.currentChanges.push({ path: normalizePath(path), change: 'deleted' });
      },
      move: async (from, to) => {
        await this.move(from, to);
        this.currentChanges.push({ path: normalizePath(from), change: 'deleted' }, { path: normalizePath(to), change: 'created' });
      },
    });
    return { fs: this.interceptView, changes };
  }

  // ───────────── Zurückspulen ─────────────

  /** Welche Dateien wurden ab diesem Zug geändert? */
  async changesSince(turn: number): Promise<CheckpointEntry[]> {
    return (await this.store.list()).filter((e) => e.turn >= turn);
  }

  /**
   * Stellt den Zustand vor dem angegebenen Zug wieder her.
   * Liefert die betroffenen Pfade und Warnungen (z. B. zu große Dateien ohne Sicherung).
   */
  async rewind(turn: number): Promise<{ restored: string[]; warnings: string[] }> {
    const entries = (await this.store.list()).filter((e) => e.turn >= turn).sort((a, b) => b.time - a.time || (a.id < b.id ? 1 : -1));
    const restored = new Set<string>();
    const warnings: string[] = [];
    for (const e of entries) {
      try {
        if (e.kind === 'move') {
          if (await this.fs.stat(e.to)) {
            if (await this.fs.stat(e.from)) await this.fs.remove(e.from, { recursive: true });
            await this.fs.move(e.to, e.from);
          }
          restored.add(e.from);
          continue;
        }
        if (!e.backedUp) {
          warnings.push(`${e.path} war zu groß für eine Sicherung und konnte nicht wiederhergestellt werden.`);
          continue;
        }
        if (!e.existed) {
          if (await this.fs.stat(e.path)) await this.fs.remove(e.path);
        } else {
          const data = await this.store.get(e.id);
          if (data) await this.fs.writeFile(e.path, data);
        }
        restored.add(e.path);
      } catch (err) {
        warnings.push(`${e.kind === 'move' ? e.from : e.path}: ${(err as Error).message}`);
      }
    }
    await this.store.deleteFrom(turn);
    this.backedUp.clear();
    this.readState.clear();
    if (restored.size) this.opts.onChange?.([...restored]);
    return { restored: [...restored], warnings };
  }
}
