/** ZIP-Archive lesen und schreiben, Anhänge aus E-Mails (eml, msg) holen. */
import type { PackedFile, UnpackResult } from '@bh/agent-core';
import { extname, safeName } from '@bh/fs';
import MsgReader from '@kenjiuno/msgreader';
import JSZip from 'jszip';
import PostalMime from 'postal-mime';
import { errMsg } from './util.js';

const MAX_FILES = 2000;
const MAX_TOTAL = 500 * 1024 * 1024;

/** Startet unter Windows per Doppelklick ein Programm; so etwas legen wir nicht in den Ordner. */
const EXECUTABLE = new Set(['exe', 'com', 'scr', 'pif', 'bat', 'cmd', 'msi', 'msp', 'msix', 'appx', 'ps1', 'vbs', 'vbe', 'js', 'jse', 'wsf', 'wsh', 'hta', 'lnk', 'url', 'reg', 'cpl', 'dll', 'jar', 'iso', 'img', 'vhd', 'vhdx', 'chm', 'scf']);

const CP850 =
  'ÇüéâäàåçêëèïîìÄÅÉæÆôöòûùÿÖÜø£Ø×ƒáíóúñÑªº¿®¬½¼¡«»░▒▓│┤ÁÂÀ©╣║╗╝¢¥┐└┴┬├─┼ãÃ╚╔╩╦╠═╬¤ðÐÊËÈıÍÎÏ┘┌█▄¦Ì▀ÓßÔÒõÕµþÞÚÛÙýÝ¯´\u00ad±‗¾¶§÷¸°¨·¹³²■\u00a0';

/** Dateinamen ohne UTF-8-Kennung: meist trotzdem UTF-8, sonst die alte DOS-Kodierung von Windows */
function decodeFileName(raw: string[] | Uint8Array): string {
  const bytes = raw instanceof Uint8Array ? raw : Uint8Array.from(raw, (c) => c.charCodeAt(0));
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return Array.from(bytes, (b) => (b < 0x80 ? String.fromCharCode(b) : CP850[b - 0x80]!)).join('');
  }
}

/** Relativer Pfad ohne „..“, Laufwerke und führende Schrägstriche; null = zeigt aus dem Zielordner heraus */
function safePath(path: string): string | null {
  const parts = path.replace(/\\/g, '/').split('/').filter((p) => p && p !== '.');
  if (parts.includes('..')) return null;
  return parts.map(safeName).join('/') || null;
}

const isJunk = (p: string) => /(^|\/)(__MACOSX\/|\.DS_Store$|Thumbs\.db$|desktop\.ini$)/i.test(p);

async function openZip(bytes: Uint8Array): Promise<JSZip.JSZipObject[]> {
  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes, { decodeFileName: decodeFileName as never });
  } catch (e) {
    if (/encrypted/i.test(errMsg(e))) throw new Error('Das Archiv ist mit einem Kennwort geschützt und kann hier nicht entpackt werden.');
    throw new Error('Das ist kein lesbares ZIP-Archiv (beschädigt oder anderes Format).');
  }
  const files = Object.values(zip.files).filter((f) => !f.dir && !isJunk(originalName(f)));
  if (files.length > MAX_FILES) throw new Error(`Das Archiv enthält ${files.length} Dateien (höchstens ${MAX_FILES}).`);
  return files;
}

/** JSZip entfernt „..“ stillschweigend; für die Meldung zählt der Name aus dem Archiv */
const originalName = (f: JSZip.JSZipObject) => f.unsafeOriginalName ?? f.name;
const declaredSize = (f: JSZip.JSZipObject) => Number((f as unknown as { _data?: { uncompressedSize?: number } })._data?.uncompressedSize ?? 0);

/** Liest einen Eintrag und bricht ab, sobald er größer wird als erlaubt (die Größe im Archiv kann gelogen sein). */
function readLimited(f: JSZip.JSZipObject, limit: number): Promise<Uint8Array> {
  return new Promise((resolve, reject) => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const stream = (f as unknown as { internalStream(t: 'uint8array'): JSZip.JSZipStreamHelper<Uint8Array> }).internalStream('uint8array');
    stream
      .on('data', (chunk) => {
        size += chunk.length;
        if (size > limit) {
          stream.pause();
          reject(new Error(tooBig));
        } else chunks.push(chunk);
      })
      .on('error', reject)
      .on('end', () => {
        const out = new Uint8Array(size);
        let pos = 0;
        for (const c of chunks) {
          out.set(c, pos);
          pos += c.length;
        }
        resolve(out);
      })
      .resume();
  });
}
const tooBig = `Der entpackte Inhalt ist größer als ${MAX_TOTAL / 1024 / 1024} MB.`;

export async function listZip(bytes: Uint8Array): Promise<{ path: string; size: number }[]> {
  return (await openZip(bytes)).map((f) => ({ path: originalName(f), size: declaredSize(f) }));
}

async function unpackZip(bytes: Uint8Array): Promise<UnpackResult> {
  const entries = await openZip(bytes);
  if (entries.reduce((n, f) => n + declaredSize(f), 0) > MAX_TOTAL) throw new Error(tooBig);
  const out: UnpackResult = { files: [], skipped: [] };
  let total = 0;
  for (const f of entries) {
    const name = originalName(f);
    const path = safePath(name);
    if (!path) out.skipped.push({ name, reason: 'Pfad zeigt aus dem Zielordner heraus' });
    else if (EXECUTABLE.has(extname(path))) out.skipped.push({ name, reason: 'ausführbare Datei' });
    else {
      const data = await readLimited(f, MAX_TOTAL - total);
      total += data.length;
      out.files.push({ path, bytes: data });
    }
  }
  return out;
}

interface Attachment {
  name: string;
  bytes: Uint8Array;
  inline: boolean;
}

async function mailAttachments(bytes: Uint8Array, ext: string): Promise<Attachment[]> {
  if (ext === 'msg') {
    const reader = new MsgReader(bytes.slice().buffer);
    const d = reader.getFileData();
    if (d.error) throw new Error(`MSG konnte nicht gelesen werden: ${d.error}`);
    return (d.attachments ?? []).map((a) => {
      const file = reader.getAttachment(a);
      return { name: file.fileName || a.name || 'Anhang', bytes: file.content, inline: !!a.attachmentHidden };
    });
  }
  const mail = await PostalMime.parse(bytes);
  return (mail.attachments ?? []).map((a, i) => ({
    name: a.filename || `Anhang ${i + 1}${a.mimeType === 'message/rfc822' ? '.eml' : ''}`,
    bytes: typeof a.content === 'string' ? new TextEncoder().encode(a.content) : new Uint8Array(a.content),
    // Logos und Signaturbilder, die im Text eingebettet sind
    inline: a.mimeType.startsWith('image/') && !!a.contentId && (a.related === true || a.disposition === 'inline'),
  }));
}

export async function unpack(bytes: Uint8Array, path: string): Promise<UnpackResult> {
  const ext = extname(path);
  if (ext !== 'eml' && ext !== 'msg') return unpackZip(bytes);
  const out: UnpackResult = { files: [], skipped: [] };
  for (const a of await mailAttachments(bytes, ext)) {
    const name = safeName(a.name);
    if (a.inline) out.skipped.push({ name, reason: 'im Text eingebettetes Bild' });
    else if (EXECUTABLE.has(extname(name))) out.skipped.push({ name, reason: 'ausführbare Datei' });
    else out.files.push({ path: name, bytes: a.bytes });
  }
  return out;
}

export async function pack(files: PackedFile[]): Promise<Uint8Array> {
  const zip = new JSZip();
  for (const f of files) zip.file(f.path, f.bytes, { createFolders: false });
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}
