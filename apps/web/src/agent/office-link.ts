/**
 * Bindeglied zwischen Dateien und Office-Editor im Agenten-Worker: übergibt Dokumente an das Gateway, schreibt
 * gespeicherte Fassungen zurück und merkt, wenn eine offene Datei von anderer Seite geändert wurde.
 */
import type { LiveOfficeService, Tool, Workspace } from '@bh/agent-core';
import type { GatewayClient } from '@bh/model-client';
import { liveKind, selectionScript, wrapScript } from '@bh/tools';
import type { OfficeSaveResult, OfficeSession } from './protocol';

export interface OfficeHost {
  flush(close?: boolean): Promise<void>;
  run(arg: { path: string; code: string; open: boolean }): Promise<{ result: unknown; changed: boolean } | null>;
  showSlide(arg: { path: string; slide: number }): Promise<void>;
}

interface Doc {
  id: string;
  /** Inhalt der Datei, wie ihn der Editor kennt */
  base: Uint8Array;
  /** Fassung des Editors, die wegen eines Konflikts nicht geschrieben wurde */
  pending?: Uint8Array;
  /** Neuer Inhalt der Datei, der schon gemeldet ist (null = gelöscht); Werkzeuge melden dieselbe Änderung mehrfach */
  told?: Uint8Array | null;
  /** Zugriffe auf dieselbe Datei nacheinander */
  queue: Promise<unknown>;
}

const SAVE_TRIES = 8;
const SAVE_AGAIN_MS = 400;

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((v, i) => v === b[i]);

export class OfficeLink implements LiveOfficeService {
  private docs = new Map<string, Doc>();
  private opened = new Map<string, number>();
  private seq = 0;
  constructor(private o: { gateway: GatewayClient; host: OfficeHost; workspace(): Workspace; changed(path: string): void }) {}

  private inTurn<T>(doc: Doc, fn: () => Promise<T>): Promise<T> {
    const next = doc.queue.then(fn, fn);
    doc.queue = next.catch(() => undefined);
    return next;
  }

  async open(path: string, dark: boolean): Promise<OfficeSession> {
    const kind = liveKind(path);
    if (!kind) throw new Error('Diese Datei öffnet der Office-Editor nicht.');
    const turn = ++this.seq;
    this.opened.set(path, turn);
    const base = await this.o.workspace().fs.readFile(path);
    const s = await this.o.gateway.officeOpen(base, path.split('/').pop()!, dark);
    // Antworten kommen nicht immer in der Reihenfolge der Anfragen; es zählt das zuletzt begonnene Öffnen
    if (this.opened.get(path) === turn) {
      this.docs.set(path, { id: s.id, base, queue: Promise.resolve() });
      // Bis hierher war niemand da, dem eine Änderung der Datei aufgefallen wäre
      void this.check([path]);
    }
    return { ...s, selection: wrapScript(selectionScript(kind), kind, { readOnly: true }) };
  }

  /** @param id Sitzung; ist die Datei inzwischen neu geöffnet, bleibt die neue bestehen */
  async close(path: string, id = this.docs.get(path)?.id): Promise<void> {
    if (this.docs.get(path)?.id === id) this.docs.delete(path);
    if (id) await this.o.gateway.officeClose(id).catch(() => undefined);
  }

  /** @param byAgent Änderung des Agenten: gehört zum laufenden Zug und lässt sich zurückspulen */
  save(path: string, opts: { copy?: boolean; byAgent?: boolean } = {}): Promise<{ result: OfficeSaveResult; path: string }> {
    const doc = this.docs.get(path);
    if (!doc) return Promise.resolve({ result: 'unchanged', path });
    return this.inTurn(doc, async () => {
      const ws = this.o.workspace();
      const bytes = await this.o.gateway.officeSave(doc.id);
      if (opts.copy) {
        const data = bytes ?? doc.pending ?? doc.base;
        const target = await this.copyName(path);
        await ws.writeByUser(target, data);
        return { result: 'saved', path: target };
      }
      if (!bytes) return { result: 'unchanged', path };
      const current = await ws.fs.readFile(path).catch(() => null);
      if (!current || !same(current, doc.base)) {
        doc.pending = bytes;
        return { result: 'conflict', path };
      }
      doc.base = bytes;
      if (opts.byAgent) await ws.write(path, bytes);
      else await ws.writeByUser(path, bytes);
      return { result: 'saved', path };
    });
  }

  private async copyName(path: string): Promise<string> {
    const dot = path.lastIndexOf('.');
    for (let i = 1; ; i++) {
      const p = `${path.slice(0, dot)} (Kopie aus dem Editor${i > 1 ? ` ${i}` : ''})${path.slice(dot)}`;
      if (!(await this.o.workspace().fs.stat(p))) return p;
    }
  }

  async run(path: string, code: string, opts: { open: boolean }): Promise<{ result: unknown; bytes?: Uint8Array; unsaved?: boolean } | null> {
    const r = await this.o.host.run({ path, code, open: opts.open });
    if (!r) return null;
    let saved = await this.save(path, { byAgent: true });
    // Der Editor hat die Änderung, sein Server vielleicht noch nicht
    for (let i = 0; r.changed && saved.result === 'unchanged' && i < SAVE_TRIES; i++) {
      await new Promise((ok) => setTimeout(ok, SAVE_AGAIN_MS));
      saved = await this.save(path, { byAgent: true });
    }
    if (saved.result === 'conflict') throw new Error(`${path} wurde inzwischen von einem anderen Programm geändert. Bitte neu lesen.`);
    return { result: r.result, bytes: saved.result === 'saved' ? this.docs.get(path)?.base : undefined, unsaved: (r.changed && saved.result === 'unchanged') || undefined };
  }

  showSlide(path: string, slide: number): void {
    if (this.docs.has(path)) void this.o.host.showSlide({ path, slide }).catch(() => undefined);
  }

  /** Meldet offene Dateien, deren Inhalt nicht mehr dem des Editors entspricht */
  async check(paths: string[] = [...this.docs.keys()]): Promise<void> {
    for (const path of paths) {
      const doc = this.docs.get(path);
      if (!doc) continue;
      await this.inTurn(doc, async () => {
        const now = await this.o.workspace().fs.readFile(path).catch(() => null);
        if (this.docs.get(path) !== doc || (now && same(now, doc.base))) return;
        if (doc.told !== undefined && (now && doc.told ? same(now, doc.told) : now === doc.told)) return;
        doc.told = now;
        this.o.changed(path);
      });
    }
  }

  async closeAll(): Promise<void> {
    if (this.docs.size) await this.o.host.flush(true);
  }

  private async flush(): Promise<void> {
    if (this.docs.size) await this.o.host.flush().catch(() => undefined);
  }

  /** Vor jedem Werkzeug sichern, was der Nutzer gerade getippt hat: sonst liest der Agent einen alten Stand */
  wrap(tool: Tool): Tool {
    return {
      ...tool,
      validate: async (i, ctx) => {
        await this.flush();
        return (await tool.validate?.(i, ctx)) ?? null;
      },
      run: async (i, ctx) => {
        await this.flush();
        return tool.run(i, ctx);
      },
    };
  }
}
