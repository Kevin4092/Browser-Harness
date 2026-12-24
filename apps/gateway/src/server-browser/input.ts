/** Prüft Eingaben des Clients streng: nur bekannte Arten mit Werten in festen Grenzen, nie rohe Befehle. */
import type { BrowserActRequest, BrowserCheckRequest, BrowserCollectRequest, BrowserDownloadRequest, BrowserFillRequest, BrowserInput, BrowserOpenRequest, BrowserReadRequest, BrowserTransferFile, BrowserUploadRequest, BrowserWriteRequest } from '@bh/model-client';
import { normalizeUrl } from './agent.js';
import { BrowserError } from './session.js';

type Raw = Record<string, unknown>;
const bad = (what = 'Ungültige Eingabe.') => new BrowserError(what, 400);

const obj = (v: unknown): Raw => {
  if (!v || typeof v !== 'object' || Array.isArray(v)) throw bad();
  return v as Raw;
};
const num = (v: unknown, min: number, max: number): number => {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || v > max) throw bad();
  return v;
};
const int = (v: unknown, min: number, max: number) => Math.round(num(v, min, max));
const str = (v: unknown, max: number): string => {
  if (typeof v !== 'string' || v.length > max) throw bad();
  return v;
};
const one = <T extends string>(v: unknown, list: readonly T[]): T => {
  if (!list.includes(v as T)) throw bad();
  return v as T;
};
const opt = <T>(v: unknown, fn: (v: unknown) => T): T | undefined => (v === undefined || v === null ? undefined : fn(v));
const tabId = (v: unknown) => str(v, 12);

export function parseInput(value: unknown): BrowserInput {
  const e = obj(value);
  const mods = () => opt(e.modifiers, (v) => int(v, 0, 15));
  const at = () => ({ x: num(e.x, -10, 4000), y: num(e.y, -10, 4000) });
  switch (e.type) {
    case 'mouse':
      return { type: 'mouse', action: one(e.action, ['move', 'down', 'up'] as const), ...at(), button: opt(e.button, (v) => one(v, ['none', 'left', 'middle', 'right'] as const)), buttons: opt(e.buttons, (v) => int(v, 0, 31)), clickCount: opt(e.clickCount, (v) => int(v, 0, 3)), modifiers: mods() };
    case 'wheel':
      return { type: 'wheel', ...at(), dx: num(e.dx, -5000, 5000), dy: num(e.dy, -5000, 5000), modifiers: mods() };
    case 'key':
      return { type: 'key', action: one(e.action, ['down', 'up'] as const), key: str(e.key, 32), code: opt(e.code, (v) => str(v, 32)), keyCode: opt(e.keyCode, (v) => int(v, 0, 255)), text: opt(e.text, (v) => str(v, 4)), modifiers: mods() };
    case 'text':
      return { type: 'text', text: str(e.text, 10_000) };
    case 'paste':
      return { type: 'paste', text: str(e.text, 200_000), html: opt(e.html, (v) => str(v, 500_000)) };
    case 'copy':
      return { type: 'copy', cut: e.cut === true };
    case 'navigate':
      return { type: 'navigate', url: normalizeUrl(str(e.url, 4000)).href };
    case 'back':
    case 'forward':
    case 'reload':
    case 'stop':
    case 'newTab':
    case 'closeTabs':
      return { type: e.type };
    case 'closeTab':
    case 'activate':
      return { type: e.type, tab: tabId(e.tab) };
    case 'share':
      return { type: 'share', tab: tabId(e.tab), shared: e.shared === true };
    case 'resize':
      return { type: 'resize', width: int(e.width, 1, 10_000), height: int(e.height, 1, 10_000) };
    case 'dialog':
      return { type: 'dialog', accept: e.accept === true, text: opt(e.text, (v) => str(v, 10_000)) };
    default:
      throw bad('Unbekannte Eingabe.');
  }
}

export function parseInputs(value: unknown): BrowserInput[] {
  const list = obj(value).events;
  if (!Array.isArray(list) || list.length > 200) throw bad();
  return list.map(parseInput);
}

export const parseOpen = (v: unknown): BrowserOpenRequest & { ticket?: string } => {
  const r = obj(v);
  return { url: str(r.url, 4000), newTab: r.newTab === true, ticket: opt(r.ticket, (x) => str(x, 64)) };
};

export const parseRead = (v: unknown): BrowserReadRequest => {
  const r = obj(v);
  return { tab: opt(r.tab, tabId), what: opt(r.what, (x) => one(x, ['text', 'elements', 'both', 'image'] as const)), search: opt(r.search, (x) => str(x, 200)), offset: opt(r.offset, (x) => int(x, 0, 10_000_000)) };
};

export const parseAct = (v: unknown): BrowserActRequest & { ticket?: string } => {
  const r = obj(v);
  return { action: one(r.action, ['click', 'type', 'select', 'key', 'scroll', 'wait'] as const), ref: opt(r.ref, (x) => str(x, 12)), text: opt(r.text, (x) => str(x, 20_000)), tab: opt(r.tab, tabId), ticket: opt(r.ticket, (x) => str(x, 64)) };
};

export const parseWrite = (v: unknown): BrowserWriteRequest & { ticket?: string } => {
  const r = obj(v);
  return { ref: str(r.ref, 12), markdown: str(r.markdown, 200_000), mode: one(r.mode, ['replace', 'append', 'cursor'] as const), tab: opt(r.tab, tabId), ticket: opt(r.ticket, (x) => str(x, 64)) };
};

export const parseFill = (v: unknown): BrowserFillRequest => {
  const r = obj(v);
  if (!Array.isArray(r.fields) || !r.fields.length || r.fields.length > 60) throw bad('fields: 1 bis 60 Einträge mit ref und value.');
  return { fields: r.fields.map((f) => ({ ref: str(obj(f).ref, 12), value: str(obj(f).value, 20_000) })), tab: opt(r.tab, tabId) };
};

export const parseCollect = (v: unknown): BrowserCollectRequest => {
  const r = obj(v);
  return { next: opt(r.next, (x) => str(x, 100)), table: opt(r.table, (x) => int(x, 1, 200)), details: opt(r.details, (x) => str(x, 100)), fields: opt(r.fields, (x) => (Array.isArray(x) ? x : [x]).slice(0, 40).map((f) => str(f, 100))), tab: opt(r.tab, tabId) };
};

const MAX_UPLOAD_B64 = 21 * 1024 * 1024;

export function parseTransferFiles(v: unknown): BrowserTransferFile[] {
  if (!Array.isArray(v) || !v.length || v.length > 10) throw bad('files: 1 bis 10 Dateien.');
  let total = 0;
  return v.map((item) => {
    const f = obj(item);
    const name = str(f.name, 260).replace(/[/\\]+/g, '_').replace(/^\.+/, '').trim() || 'datei';
    const type = opt(f.type, (x) => str(x, 120)) || 'application/octet-stream';
    const data = str(f.data, MAX_UPLOAD_B64);
    total += data.length;
    if (total > MAX_UPLOAD_B64) throw bad('Die Dateien sind zusammen zu groß (höchstens 15 MB).');
    return { name, type, data };
  });
}

export const parseDownload = (v: unknown): BrowserDownloadRequest & { ticket?: string } => {
  const r = obj(v);
  const ref = opt(r.ref, (x) => str(x, 12));
  const url = opt(r.url, (x) => str(x, 4000));
  if (!ref && !url) throw bad('Für BrowserDownload ist ref oder url nötig.');
  return { ref, url, tab: opt(r.tab, tabId), ticket: opt(r.ticket, (x) => str(x, 64)) };
};

export const parseUpload = (v: unknown): BrowserUploadRequest & { ticket?: string } => {
  const r = obj(v);
  return { ref: str(r.ref, 12), files: parseTransferFiles(r.files), tab: opt(r.tab, tabId), ticket: opt(r.ticket, (x) => str(x, 64)) };
};

export const parseCheck = (v: unknown): BrowserCheckRequest => {
  const r = obj(v);
  const kind = one(r.kind, ['open', 'act', 'write', 'fill', 'download', 'upload'] as const);
  if (kind === 'open') return { kind, ...parseOpen(r) };
  if (kind === 'act') return { kind, ...parseAct(r) };
  if (kind === 'fill') return { kind, ...parseFill(r) };
  if (kind === 'download') return { kind, ...parseDownload(r) };
  if (kind === 'upload') {
    const names = Array.isArray(r.fileNames) ? r.fileNames.slice(0, 10).map((x) => str(x, 260)) : [];
    return { kind, ref: str(r.ref, 12), fileNames: names, tab: opt(r.tab, tabId) };
  }
  return { kind, ...parseWrite(r) };
};
