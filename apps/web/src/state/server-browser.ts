/**
 * Der Browser auf dem Server aus Sicht der Oberfläche: Bild- und Zustandsstrom lesen, Eingaben streng
 * nacheinander in kleinen Bündeln senden. Bilder gehen an React vorbei direkt an die Zeichenfläche.
 */
import { type BrowserDialog, type BrowserDownloadInfo, type BrowserEvent, type BrowserFileChooser, type BrowserInput, type BrowserInputResult, type BrowserPointer, type BrowserTab, type BrowserTransferFile, FrameDecoder, FRAME_IMAGE, FRAME_STATE, type GatewayClient } from '@bh/model-client';

export type BrowserStatus = 'empty' | 'connecting' | 'ready' | 'disconnected' | 'busy' | 'ended';

export interface BrowserViewState {
  status: BrowserStatus;
  message?: string;
  tabs: BrowserTab[];
  active: string | null;
  dialog: BrowserDialog | null;
  agentBusy: boolean;
  viewport: { width: number; height: number };
  cursor: string;
  hint?: string;
  /** Heruntergeladene Dateien dieser Sitzung, neueste zuerst */
  downloads: BrowserDownloadInfo[];
  /** Offene Dateiauswahl der aktuellen Seite */
  fileChooser: BrowserFileChooser | null;
  /** Letzte Bewegung des Agenten; n zählt mit, damit auch derselbe Klick noch einmal zu sehen ist */
  pointer?: BrowserPointer & { n: number };
}

export const EMPTY_BROWSER: BrowserViewState = { status: 'empty', tabs: [], active: null, dialog: null, agentBusy: false, viewport: { width: 1280, height: 800 }, cursor: 'default', downloads: [], fileChooser: null };

export type BrowserClient = Pick<GatewayClient, 'browserSession' | 'browserOpenSession' | 'browserEndSession' | 'browserStream' | 'browserInput' | 'browserDownload' | 'browserUpload'>;

const MAX_UPLOAD_BYTES = 15 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 0x8000) out += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(out);
}

/** Ansicht so breit wie der Bereich, mindestens 1024 px (dann verkleinert dargestellt) */
export function viewSize(width: number, height: number): { width: number; height: number; scale: number } {
  const w = Math.min(1920, Math.max(1024, Math.round(width)));
  const scale = width > 0 ? Math.min(1, width / w) : 1;
  return { width: w, height: Math.min(2000, Math.max(480, Math.round(height / scale))), scale };
}

/** Bewegungen und Raddrehungen zusammenfassen, solange sie noch nicht abgeschickt sind */
export function enqueue(queue: BrowserInput[], e: BrowserInput): void {
  const last = queue[queue.length - 1];
  if (e.type === 'mouse' && e.action === 'move' && last?.type === 'mouse' && last.action === 'move') queue[queue.length - 1] = e;
  else if (e.type === 'wheel' && last?.type === 'wheel') queue[queue.length - 1] = { ...e, dx: clamp(e.dx + last.dx), dy: clamp(e.dy + last.dy) };
  else if (e.type === 'resize' && last?.type === 'resize') queue[queue.length - 1] = e;
  else queue.push(e);
}
const clamp = (v: number) => Math.max(-5000, Math.min(5000, v));

interface Deps {
  client: BrowserClient;
  changed(state: BrowserViewState): void;
}

export class ServerBrowserView {
  state: BrowserViewState = EMPTY_BROWSER;
  private id: string | null = null;
  private abort?: AbortController;
  private queue: BrowserInput[] = [];
  private waiting: ((r: BrowserInputResult) => void)[] = [];
  private sending = false;
  private size = { width: 1280, height: 800 };
  private sink?: (image: Blob) => Promise<void> | void;
  private lastImage?: Blob;
  private hintTimer?: ReturnType<typeof setTimeout>;
  private opening?: Promise<boolean>;

  constructor(private deps: Deps) {}

  private set(patch: Partial<BrowserViewState>): void {
    this.state = { ...this.state, ...patch };
    this.deps.changed(this.state);
  }

  /** Zeichenfläche anmelden; bekommt sofort das letzte Bild */
  attach(sink: (image: Blob) => Promise<void> | void): () => void {
    this.sink = sink;
    if (this.lastImage) void sink(this.lastImage);
    return () => {
      if (this.sink === sink) this.sink = undefined;
    };
  }

  /** Läuft schon eine Sitzung (etwa vom Agenten geöffnet), dann mitschauen */
  async refresh(): Promise<void> {
    if (this.abort || this.opening) return;
    try {
      const { id } = await this.deps.client.browserSession();
      if (id && !this.abort) void this.connect(id);
    } catch {
      /* beim nächsten Mal */
    }
  }

  /** Sitzung anlegen bzw. übernehmen */
  start(): Promise<boolean> {
    if (this.id && this.abort) return Promise.resolve(true);
    this.opening ??= (async () => {
      this.set({ status: 'connecting', message: undefined });
      try {
        const { id } = await this.deps.client.browserOpenSession(this.size.width, this.size.height);
        void this.connect(id);
        return true;
      } catch (e) {
        const status = (e as { status?: number }).status;
        this.set({ status: status === 429 ? 'busy' : 'disconnected', message: (e as Error).message });
        return false;
      } finally {
        this.opening = undefined;
      }
    })();
    return this.opening;
  }

  private async connect(id: string): Promise<void> {
    this.abort?.abort();
    const abort = new AbortController();
    this.abort = abort;
    this.id = id;
    if (this.state.status !== 'ready') this.set({ status: 'connecting', message: undefined });
    let ended = false;
    try {
      const res = await this.deps.client.browserStream(id, abort.signal);
      this.send({ type: 'resize', ...this.size });
      const reader = res.body!.getReader();
      const decoder = new FrameDecoder();
      for (;;) {
        const { value, done } = await reader.read();
        if (done) break;
        const frames = decoder.push(value);
        const newest = frames.map((f) => f.kind).lastIndexOf(FRAME_IMAGE);
        for (const [i, f] of frames.entries()) {
          if (f.kind === FRAME_STATE) ended = this.onEvent(JSON.parse(new TextDecoder().decode(f.payload)) as BrowserEvent) || ended;
          // Erst zeichnen, dann weiterlesen: so staut sich nichts an; überholte Bilder entfallen
          else if (f.kind === FRAME_IMAGE && i === newest) {
            this.lastImage = new Blob([f.payload], { type: 'image/jpeg' });
            await this.sink?.(this.lastImage);
          }
        }
      }
    } catch (e) {
      if (abort.signal.aborted) return;
      if ((e as { status?: number }).status === 404) {
        this.reset('ended', 'Die Browser-Sitzung gibt es nicht mehr.');
        return;
      }
    }
    if (abort.signal.aborted || this.abort !== abort) return;
    this.abort = undefined;
    if (!ended) this.set({ status: 'disconnected', message: 'Die Verbindung zum Browser ist getrennt.' });
  }

  /** true, wenn der Strom damit regulär endet */
  private onEvent(e: BrowserEvent): boolean {
    if (e.type === 'state') {
      const { type: _, ...state } = e;
      // Andere Seite: Der Rahmen gehört zu einem Element, das es nicht mehr gibt
      const url = (s: Pick<BrowserViewState, 'tabs' | 'active'>) => s.tabs.find((t) => t.id === s.active)?.url;
      const changedPage = url(state) !== url(this.state);
      const pointer = this.state.pointer?.box && changedPage ? { ...this.state.pointer, box: undefined } : this.state.pointer;
      const fileChooser = changedPage ? null : this.state.fileChooser;
      this.set({ ...state, pointer, fileChooser, status: 'ready', message: undefined });
    } else if (e.type === 'cursor') this.set({ cursor: e.cursor });
    else if (e.type === 'pointer') {
      const { type: _, ...p } = e;
      this.set({ pointer: { ...p, n: (this.state.pointer?.n ?? 0) + 1 } });
    } else if (e.type === 'download') {
      const item: BrowserDownloadInfo = { id: e.id, filename: e.filename, size: e.size, mime: e.mime };
      this.set({ downloads: [item, ...this.state.downloads.filter((d) => d.id !== item.id)].slice(0, 5) });
    } else if (e.type === 'fileChooser') {
      this.set({ fileChooser: { tab: e.tab, multiple: e.multiple } });
    } else if (e.type === 'hint') {
      this.set({ hint: e.text });
      clearTimeout(this.hintTimer);
      this.hintTimer = setTimeout(() => this.set({ hint: undefined }), 6000);
    } else {
      // Von einem anderen Fenster übernommen: die Sitzung läuft weiter
      if (e.reason === 'taken') {
        this.abort = undefined;
        this.set({ status: 'disconnected', message: e.message });
      } else this.reset('ended', e.message);
      return true;
    }
    return false;
  }

  private reset(status: BrowserStatus, message?: string): void {
    this.abort?.abort();
    this.abort = undefined;
    this.id = null;
    this.lastImage = undefined;
    this.queue = [];
    for (const w of this.waiting.splice(0)) w({});
    this.set({ ...EMPTY_BROWSER, status, message });
  }

  /** Bereich ausgeblendet: nicht mehr übertragen, die Sitzung bleibt */
  hide(): void {
    this.abort?.abort();
    this.abort = undefined;
  }

  /** Seiten schließen, Anmeldungen behalten; liefert, wie viele wegen ungespeicherter Eingaben offen blieben */
  async closeTabs(): Promise<number> {
    const id = this.id ?? (await this.deps.client.browserSession().catch(() => ({ id: null }))).id;
    if (!id) return 0;
    this.lastImage = undefined;
    this.set({ tabs: [], active: null, dialog: null, pointer: undefined });
    return (await this.deps.client.browserInput(id, [{ type: 'closeTabs' }]).catch(() => ({ kept: 0 }))).kept ?? 0;
  }

  async end(): Promise<void> {
    const id = this.id ?? (await this.deps.client.browserSession().catch(() => ({ id: null }))).id;
    this.reset('empty');
    if (id) await this.deps.client.browserEndSession(id).catch(() => undefined);
  }

  resize(width: number, height: number): void {
    if (width === this.size.width && height === this.size.height) return;
    this.size = { width, height };
    if (this.abort) this.send({ type: 'resize', width, height });
  }

  send(e: BrowserInput): void {
    if (!this.id) return;
    enqueue(this.queue, e);
    void this.flush();
  }

  /** Adresse öffnen; startet bei Bedarf die Sitzung */
  async navigate(url: string): Promise<void> {
    if (!(await this.start())) return;
    this.send({ type: 'navigate', url });
  }

  copy(cut = false): Promise<{ text: string; html: string }> {
    if (!this.id) return Promise.resolve({ text: '', html: '' });
    return new Promise((resolve) => {
      this.waiting.push((r) => resolve(r.clipboard ?? { text: '', html: '' }));
      this.send({ type: 'copy', cut });
    });
  }

  dismissDownload(downloadId: string): void {
    this.set({ downloads: this.state.downloads.filter((d) => d.id !== downloadId) });
  }

  dismissFileChooser(): void {
    this.set({ fileChooser: null });
  }

  async fetchDownload(downloadId: string): Promise<ArrayBuffer | null> {
    if (!this.id) return null;
    try {
      return await this.deps.client.browserDownload(this.id, downloadId);
    } catch (e) {
      this.onEvent({ type: 'hint', text: (e as Error).message });
      return null;
    }
  }

  async uploadFiles(files: FileList | File[]): Promise<void> {
    if (!this.id) return;
    const list = [...files].slice(0, 10);
    if (!list.length) return;
    const total = list.reduce((n, f) => n + f.size, 0);
    if (total > MAX_UPLOAD_BYTES) {
      this.onEvent({ type: 'hint', text: 'Die gewählten Dateien sind zusammen größer als 15 MB.' });
      return;
    }
    try {
      const payload: BrowserTransferFile[] = [];
      for (const f of list) {
        const bytes = new Uint8Array(await f.arrayBuffer());
        payload.push({ name: f.name, type: f.type || 'application/octet-stream', data: bytesToBase64(bytes) });
      }
      const r = await this.deps.client.browserUpload(this.id, payload);
      this.set({ fileChooser: null });
      this.onEvent({ type: 'hint', text: r.names.length === 1 ? `Datei übernommen: ${r.names[0]}` : `${r.names.length} Dateien übernommen.` });
    } catch (e) {
      this.set({ fileChooser: null });
      this.onEvent({ type: 'hint', text: (e as Error).message });
    }
  }

  private async flush(): Promise<void> {
    if (this.sending) return;
    this.sending = true;
    try {
      while (this.queue.length && this.id) {
        const batch = this.queue.splice(0, 100);
        const wantsReply = batch.some((e) => e.type === 'copy');
        const waiting = wantsReply ? this.waiting.splice(0) : [];
        try {
          const result = await this.deps.client.browserInput(this.id, batch);
          for (const w of waiting) w(result);
        } catch (e) {
          for (const w of waiting) w({});
          if ((e as { status?: number }).status === 404) this.reset('ended', 'Die Browser-Sitzung gibt es nicht mehr.');
          else this.onEvent({ type: 'hint', text: (e as Error).message });
        }
      }
    } finally {
      this.sending = false;
    }
  }
}
