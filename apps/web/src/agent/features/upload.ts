/**
 * Text aus einer angehängten Fremddatei gewinnen (Worker). Nur lesen, nichts schreiben.
 * documents.detect/extract wie runtime.extractText, Bilder über OCR, falls eingerichtet.
 * Fehler tragen einen Text für den Nutzer (Du-Form).
 */
import type { DocumentService } from '@bh/agent-core';
import { ATTACH_LIMITS } from '../../state/features/attachments';

export interface UploadDeps {
  documents?: DocumentService;
  /** Texterkennung für Bilder; fehlt, wenn auf dem Server keine OCR eingerichtet ist */
  ocr?: (base64: string, mime: string, signal?: AbortSignal) => Promise<{ text: string }>;
}

export interface UploadResult {
  text: string;
  kind: string;
  truncated: boolean;
  pages?: number;
}

export function looksBinary(bytes: Uint8Array): boolean {
  return bytes.subarray(0, 8000).includes(0);
}

export function decodeText(bytes: Uint8Array): string {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes).replace(/^﻿/, '');
  } catch {
    return new TextDecoder('windows-1252').decode(bytes);
  }
}

export function toBase64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

export function imageMime(name: string, head: Uint8Array): string {
  if (head[0] === 0x89 && head[1] === 0x50) return 'image/png';
  if (head[0] === 0xff && head[1] === 0xd8) return 'image/jpeg';
  if (head[0] === 0x47 && head[1] === 0x49) return 'image/gif';
  const ext = name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'jpg' || ext === 'jpeg') return 'image/jpeg';
  if (ext === 'svg') return 'image/svg+xml';
  return `image/${ext || 'png'}`;
}

function cap(text: string, truncated = false): { text: string; truncated: boolean } {
  return text.length > ATTACH_LIMITS.maxChars ? { text: text.slice(0, ATTACH_LIMITS.maxChars), truncated: true } : { text, truncated };
}

export async function extractUpload(deps: UploadDeps, arg: { name: string; data: ArrayBuffer }): Promise<UploadResult> {
  const { name } = arg;
  const bytes = new Uint8Array(arg.data);
  if (!bytes.length) throw new Error(`${name} ist leer.`);
  if (bytes.length > ATTACH_LIMITS.maxBytes) throw new Error(`${name} ist zu groß (höchstens 25 MB).`);
  const docs = deps.documents;
  const head = bytes.subarray(0, 4096);
  const kind = docs ? docs.detect(name, head) : looksBinary(bytes) ? 'binary' : 'text';

  if (kind === 'text') return { ...cap(decodeText(bytes)), kind };

  if (kind === 'image') {
    if (!deps.ocr) throw new Error(`${name} ist ein Bild, und auf diesem Server ist keine Texterkennung eingerichtet.`);
    const { text } = await deps.ocr(toBase64(bytes), imageMime(name, head));
    if (!text.trim()) throw new Error(`Auf ${name} habe ich keinen Text gefunden.`);
    return { ...cap(text.trim()), kind };
  }

  if (!docs || kind === 'binary') throw new Error(`Aus ${name} lässt sich kein Text gewinnen. Das Dateiformat kenne ich nicht.`);

  const doc = await docs.extract(bytes, name, { maxChars: ATTACH_LIMITS.maxChars * 4 });
  if (!doc.text.trim()) {
    if (doc.needsOcr || kind === 'pdf') throw new Error(`Aus ${name} lässt sich kein Text gewinnen (vermutlich ein Scan).`);
    throw new Error(`Aus ${name} lässt sich kein Text gewinnen.`);
  }
  const pages = kind === 'pdf' || kind === 'pptx' ? (doc.pageCount ?? doc.pages?.length) : undefined;
  const out: UploadResult = { ...cap(doc.text), kind };
  if (pages) out.pages = pages;
  return out;
}
