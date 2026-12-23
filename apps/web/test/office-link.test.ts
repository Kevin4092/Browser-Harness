import { MemoryCheckpointStore, type Tool, Workspace } from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';
import type { GatewayClient } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { OfficeLink } from '../src/agent/office-link';

const bytes = (s: string) => new TextEncoder().encode(s);

async function setup() {
  const fs = new MemoryFs('P', { 'Ordner/a.docx': 'alt', 'b.xlsx': 'b' });
  const ws = new Workspace(fs, new MemoryCheckpointStore());
  ws.setTurn(1);
  const log: unknown[][] = [];
  const changed: string[] = [];
  /** Was der Editor beim nächsten Sichern liefert bzw. tut */
  const editor = { opening: [] as (() => Promise<void>)[], late: 0, changed: false, next: null as Uint8Array | null, result: 'ok' as unknown, nutzbar: true, flushFails: false };
  let n = 0;
  const gateway = {
    officeOpen: async (data: Uint8Array, name: string, dark: boolean) => {
      log.push(['open', name, new TextDecoder().decode(data), dark]);
      const id = `s${++n}`;
      await editor.opening.shift()?.();
      return { id, script: 'api.js', config: {} };
    },
    officeSave: async (id: string) => {
      log.push(['save', id]);
      if (editor.late-- > 0) return null;
      const b = editor.next;
      editor.next = null;
      return b;
    },
    officeClose: async (id: string) => void log.push(['close', id]),
  } as unknown as GatewayClient;
  const host = {
    flush: async (close?: boolean) => {
      log.push(['flush', !!close]);
      if (editor.flushFails) throw new Error('weg');
    },
    run: async (a: { path: string; code: string; open: boolean }) => {
      log.push(['run', a.path, a.open]);
      return editor.nutzbar ? { result: editor.result, changed: editor.changed } : null;
    },
    showSlide: async (a: { path: string; slide: number }) => void log.push(['slide', a.path, a.slide]),
  };
  const link = new OfficeLink({ gateway, host, workspace: () => ws, changed: (p) => changed.push(p) });
  const read = async (p: string) => new TextDecoder().decode(await fs.readFile(p));
  const markRead = async (p: string) => ws.markRead((await fs.stat(p))!);
  return { fs, ws, log, changed, editor, link, read, markRead };
}

const A = 'Ordner/a.docx';

describe('OfficeLink: Öffnen und Sichern', () => {
  it('übergibt Inhalt und Dateinamen und liefert das Auswahl-Skript', async () => {
    const m = await setup();
    const s = await m.link.open(A, true);
    expect(s).toMatchObject({ id: 's1', script: 'api.js' });
    expect(s.selection).toContain('GetRangeBySelect');
    expect(m.log).toEqual([['open', 'a.docx', 'alt', true]]);
    await expect(m.link.open('x.pdf', false)).rejects.toThrow(/öffnet der Office-Editor nicht/);
  });

  it('schreibt nur Änderungen zurück, mehrfach hintereinander', async () => {
    const m = await setup();
    await m.link.open(A, false);
    expect(await m.link.save(A)).toEqual({ result: 'unchanged', path: A });
    for (const v of ['neu', 'neuer']) {
      m.editor.next = bytes(v);
      expect(await m.link.save(A)).toEqual({ result: 'saved', path: A });
      expect(await m.read(A)).toBe(v);
    }
    expect(await m.link.save('b.xlsx')).toEqual({ result: 'unchanged', path: 'b.xlsx' });
  });

  it('führt gleichzeitige Sicherungen derselben Datei nacheinander aus', async () => {
    const m = await setup();
    await m.link.open(A, false);
    m.editor.next = bytes('neu');
    expect(await Promise.all([m.link.save(A), m.link.save(A)])).toMatchObject([{ result: 'saved' }, { result: 'unchanged' }]);
  });

  it('eigene Eingaben: kein Sicherungspunkt, das Modell muss neu lesen', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.markRead(A);
    m.editor.next = bytes('getippt');
    await m.link.save(A);
    expect(await m.ws.changesSince(1)).toEqual([]);
    expect(await m.ws.staleReason(A)).toContain('erneut lesen');
    await m.ws.rewind(1);
    expect(await m.read(A)).toBe('getippt');
  });

  it('Änderung des Agenten: lässt sich zurückspulen und gilt als gelesen', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.markRead(A);
    m.editor.next = bytes('vom Agenten');
    await m.link.save(A, { byAgent: true });
    expect(await m.ws.changesSince(1)).toMatchObject([{ kind: 'content', path: A, existed: true }]);
    expect(await m.ws.staleReason(A)).toBeNull();
    await m.ws.rewind(1);
    expect(await m.read(A)).toBe('alt');
  });

  it('überschreibt bei Änderung von außen nichts und legt die Fassung auf Wunsch als Kopie ab', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.fs.writeFile(A, 'von außen');
    m.editor.next = bytes('aus dem Editor');
    expect(await m.link.save(A)).toEqual({ result: 'conflict', path: A });
    expect(await m.read(A)).toBe('von außen');

    const copy = 'Ordner/a (Kopie aus dem Editor).docx';
    expect(await m.link.save(A, { copy: true })).toEqual({ result: 'saved', path: copy });
    expect(await m.read(copy)).toBe('aus dem Editor');
    expect((await m.link.save(A, { copy: true })).path).toBe('Ordner/a (Kopie aus dem Editor 2).docx');
    expect(await m.read(A)).toBe('von außen');
  });

  it('meldet auch eine inzwischen gelöschte Datei als Konflikt, ohne sie neu anzulegen', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.fs.remove(A);
    m.editor.next = bytes('neu');
    expect((await m.link.save(A)).result).toBe('conflict');
    expect(await m.fs.stat(A)).toBeNull();
  });
});

describe('OfficeLink: Skripte', () => {
  it('sichert nach dem Skript als Änderung des Agenten und liefert den neuen Inhalt', async () => {
    const m = await setup();
    await m.link.open(A, false);
    m.editor.next = bytes('neu');
    expect(await m.link.run(A, 'code', { open: true })).toEqual({ result: 'ok', bytes: bytes('neu') });
    expect(await m.ws.changesSince(1)).toHaveLength(1);
    expect(await m.link.run(A, 'code', { open: false })).toEqual({ result: 'ok', bytes: undefined });
    expect(m.log).toContainEqual(['run', A, false]);
  });

  it('fragt nach, wenn der Server des Editors die Änderung noch nicht hat, und sagt sonst, dass sie fehlt', async () => {
    const m = await setup();
    await m.link.open(A, false);
    m.editor.changed = true;
    m.editor.late = 2;
    m.editor.next = bytes('neu');
    expect(await m.link.run(A, 'code', { open: true })).toEqual({ result: 'ok', bytes: bytes('neu') });
    m.editor.late = 99;
    expect(await m.link.run(A, 'code', { open: true })).toEqual({ result: 'ok', unsaved: true });
  }, 10_000);

  it('schließt beim nahtlosen Wechsel nur die alte Sitzung', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.link.open(A, false);
    await m.link.close(A, 's1');
    m.editor.next = bytes('neu');
    expect((await m.link.save(A)).result).toBe('saved');
    m.link.showSlide(A, 3);
    expect(m.log.filter((l) => l[0] !== 'open')).toEqual([['close', 's1'], ['save', 's2'], ['slide', A, 3]]);
  });

  it('gibt null zurück, wenn der Editor nicht nutzbar ist, und meldet Konflikte als Fehler', async () => {
    const m = await setup();
    await m.link.open(A, false);
    m.editor.nutzbar = false;
    expect(await m.link.run(A, 'code', { open: false })).toBeNull();
    expect(m.log.filter((l) => l[0] === 'save')).toEqual([]);
    m.editor.nutzbar = true;
    await m.fs.writeFile(A, 'von außen');
    m.editor.next = bytes('neu');
    await expect(m.link.run(A, 'code', { open: true })).rejects.toThrow(/anderen Programm/);
    expect(await m.read(A)).toBe('von außen');
  });
});

describe('OfficeLink: Abgleich und Schließen', () => {
  it('meldet offene Dateien, die sich außerhalb des Editors geändert haben', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.link.open('b.xlsx', false);
    await m.link.check();
    m.editor.next = bytes('neu');
    await m.link.save(A);
    await m.link.check([A, 'b.xlsx', 'nicht offen.docx']);
    expect(m.changed).toEqual([]);
    await m.fs.writeFile(A, 'von außen');
    await m.fs.remove('b.xlsx');
    await m.link.check();
    expect(m.changed).toEqual([A, 'b.xlsx']);
  });

  it('behält die neuere Sitzung, wenn die Antwort auf das ältere Öffnen später kommt', async () => {
    const m = await setup();
    let answer!: () => void;
    m.editor.opening = [() => new Promise<void>((r) => (answer = r))];
    const old = m.link.open(A, false);
    await expect.poll(() => m.log.length).toBe(1);
    await m.link.open(A, false);
    answer();
    // Die Oberfläche räumt die überholte Sitzung weg
    await m.link.close(A, (await old).id);
    expect(m.log.at(-1)).toEqual(['close', 's1']);
    m.editor.next = bytes('getippt');
    expect(await m.link.save(A)).toMatchObject({ result: 'saved' });
    await m.fs.writeFile(A, 'vom Agenten');
    await m.link.check([A]);
    expect(m.changed).toEqual([A]);
  });

  it('bemerkt eine Änderung, während das Dokument noch öffnet', async () => {
    const m = await setup();
    m.editor.opening = [() => m.fs.writeFile(A, 'neuer').then(() => m.link.check([A]))];
    await m.link.open(A, false);
    await expect.poll(() => m.changed).toEqual([A]);
  });

  it('meldet denselben neuen Inhalt nur einmal, einen weiteren wieder', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.fs.writeFile(A, 'neu');
    await Promise.all([m.link.check([A]), m.link.check([A])]);
    expect(m.changed).toEqual([A]);
    await m.fs.writeFile(A, 'noch neuer');
    await m.link.check([A]);
    expect(m.changed).toEqual([A, A]);
  });

  it('schließt die Sitzung und vergisst die Datei', async () => {
    const m = await setup();
    await m.link.open(A, false);
    await m.link.close(A);
    await m.link.close(A);
    expect(m.log.filter((l) => l[0] === 'close')).toEqual([['close', 's1']]);
    await m.fs.writeFile(A, 'anders');
    await m.link.check();
    expect(m.changed).toEqual([]);
  });

  it('closeAll sichert und schließt über die Oberfläche, nur wenn etwas offen ist', async () => {
    const m = await setup();
    await m.link.closeAll();
    expect(m.log).toEqual([]);
    await m.link.open(A, false);
    await m.link.closeAll();
    expect(m.log.at(-1)).toEqual(['flush', true]);
  });

  it('sichert vor Prüfung und Ausführung jedes Werkzeugs, solange etwas offen ist', async () => {
    const m = await setup();
    const tool = {
      name: 'Read',
      validate: async () => (m.log.push(['validate']), 'nein'),
      run: async () => (m.log.push(['tool']), { content: 'ok' }),
    } as unknown as Tool;
    const wrapped = m.link.wrap(tool);
    expect(wrapped.name).toBe('Read');
    await wrapped.run({}, {} as never);
    expect(m.log).toEqual([['tool']]);

    await m.link.open(A, false);
    m.log.length = 0;
    expect(await wrapped.validate!({}, {} as never)).toBe('nein');
    m.editor.flushFails = true;
    expect(await wrapped.run({}, {} as never)).toEqual({ content: 'ok' });
    expect(m.log).toEqual([['flush', false], ['validate'], ['flush', false], ['tool']]);
    expect(await m.link.wrap({ ...tool, validate: undefined }).validate!({}, {} as never)).toBeNull();
  });
});
