/** Word: Die Oberfläche zeichnet die Datei selbst; hier entstehen nur die Absatztexte der vorigen Fassung zum Markieren. */
import type { OfficeView } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, type El, parse, W } from './edit-office.js';

/** Text je Absatz ohne Leerraum und Trennzeichen (dieselbe Regel nutzt WordView in der Web-App), gelöschter Text der Änderungsverfolgung zählt mit (er ist in der Ansicht sichtbar) */
export async function paragraphKeys(bytes: Uint8Array): Promise<string[]> {
  const xml = await (await JSZip.loadAsync(bytes)).file('word/document.xml')?.async('string');
  if (!xml) return [];
  const text = new Map<El, string>();
  for (const t of Array.from(parse(xml).getElementsByTagNameNS(W, '*') as unknown as ArrayLike<El>)) {
    if (t.localName !== 't' && t.localName !== 'delText') continue;
    let p = t.parentNode as El | null;
    while (p && !(p.namespaceURI === W && p.localName === 'p')) p = p.parentNode as El | null;
    if (p) text.set(p, (text.get(p) ?? '') + (t.textContent ?? ''));
  }
  return [...text.values()].map((s) => s.replace(/[\s\u00AD\u2010\u2011]/g, '')).filter(Boolean);
}

export async function viewDocx(_bytes: Uint8Array, before?: Uint8Array): Promise<OfficeView> {
  return { type: 'docx', ...(before ? { before: await paragraphKeys(before) } : {}) };
}
