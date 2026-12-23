/**
 * Word-Tabellen über ihren Zielzustand ändern: Das Modell schreibt die Tabelle so auf, wie sie danach aussehen soll,
 * hier wird abgeglichen, welche Zeilen und Spalten neu sind, wegfallen oder sich ändern. Die Gestaltung bleibt.
 */
import type { OfficeEditResult } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, childEls, firstChild, parse, serialize, short, W } from './edit-office.js';

type El = Element;

const plain = (s: string) => s.replace(/<br\s*\/?>/gi, ' ').replace(/\\([|*_#\\])/g, '$1').replace(/\*\*|__|`/g, '').replace(/^\*(.*)\*$/, '$1').replace(/\s+/g, ' ').trim();
const same = (a: string, b: string) => plain(a).toLowerCase() === plain(b).toLowerCase();
const NUMBER = /^[-–−+]?\s*(?:€|EUR|\$)?\s*[\d.,'\s]*\d\s*(?:€|EUR|\$|%|Std\.?|h|Stk\.?|Stück)?$/i;
export const TOTAL = /^\s*(?:zwischen|netto|gesamt|end)?(?:summe|betrag|gesamt|total|insgesamt|netto|brutto)|mwst|ust\b|umsatzsteuer|mehrwertsteuer/i;

/** Zeilen einer Markdown-Tabelle ohne die Trennzeile */
export function markdownRows(md: string): string[][] {
  const rows = md
    .split('\n')
    .map((l) => l.trim())
    .filter((l) => l.startsWith('|'))
    .map((l) => l.replace(/^\|/, '').replace(/(?<!\\)\|\s*$/, '').split(/(?<!\\)\|/).map((c) => c.trim()));
  return rows.filter((r, i) => !(i === 1 && r.every((c) => /^:?-{1,}:?$/.test(c))));
}

const kids = (el: El, name: string) => childEls(el).filter((c) => c.localName === name);
const cellText = (tc: El) => kids(tc, 'p').map((p) => byTag(p, W, 't').map((t) => t.textContent ?? '').join('')).join(' ').replace(/\s+/g, ' ').trim();
const span = (tc: El) => Number(byTag(tc, W, 'gridSpan')[0]?.getAttributeNS(W, 'val') ?? 1) || 1;

interface OldRow {
  tr: El;
  cells: { tc: El; text: string; from: number; to: number }[];
}

function readRow(tr: El): OldRow {
  let at = 0;
  const cells = kids(tr, 'tc').map((tc) => {
    const n = span(tc);
    const c = { tc, text: cellText(tc), from: at, to: at + n - 1 };
    at += n;
    return c;
  });
  return { tr, cells };
}

/** Alte Spalte → neue Spalte (oder -1), zugeordnet über die Überschriften */
function matchColumns(old: string[], next: string[]): number[] {
  const map = old.map((h) => (h ? next.findIndex((n) => same(n, h)) : -1));
  const used = new Set(map.filter((x) => x >= 0));
  if (old.length === next.length) {
    // Gleich viele: Was keinen Namen wiederfindet, wurde umbenannt
    old.forEach((_, i) => {
      if (map[i]! < 0 && !used.has(i)) {
        map[i] = i;
        used.add(i);
      }
    });
  } else {
    // Leere oder umbenannte Überschriften zwischen zugeordneten Nachbarn
    old.forEach((h, i) => {
      if (map[i]! >= 0) return;
      const guess = i === 0 ? 0 : (map[i - 1] ?? -2) + 1;
      if (!used.has(guess) && guess >= 0 && guess < next.length && (!h || !next[guess])) {
        map[i] = guess;
        used.add(guess);
      }
    });
  }
  return map;
}

/** Werte der neuen Zeile für die Zellen der alten; verbundene Zellen bekommen, was in ihren Spalten steht */
function valuesFor(row: OldRow, next: string[], columns: number[], width: number): string[] {
  if (next.length === row.cells.length && next.length < width) return next;
  return row.cells.map((c) => {
    const at = [];
    for (let i = c.from; i <= c.to; i++) if ((columns[i] ?? -1) >= 0) at.push(next[columns[i]!] ?? '');
    return at.filter(Boolean).join(' ');
  });
}

/** Wie gut passen zwei Zeilen zusammen? Die Bezeichnung zählt am meisten */
function likeness(row: OldRow, next: string[], columns: number[], width: number): number {
  const v = valuesFor(row, next, columns, width);
  const key = row.cells.findIndex((c) => c.text && !NUMBER.test(c.text));
  if (key >= 0) {
    const [a, b] = [plain(row.cells[key]!.text).toLowerCase(), plain(v[key] ?? '').toLowerCase()];
    if (a === b) return 3;
    if (b && (a.includes(b) || b.includes(a))) return 2;
    const words = new Set(a.split(/\W+/u).filter((w) => w.length > 3));
    if (b.split(/\W+/u).some((w) => words.has(w))) return 1.2;
  }
  const filled = row.cells.filter((c) => c.text);
  const equal = row.cells.filter((c, i) => c.text && same(c.text, v[i] ?? '')).length;
  return filled.length ? (equal / filled.length) * 1.5 : 0;
}

/** Beste Zuordnung in der gegebenen Reihenfolge: für jede neue Zeile die alte oder -1 */
function matchRows(old: OldRow[], next: string[][], columns: number[], width: number): number[] {
  const score = old.map((o) => next.map((n) => likeness(o, n, columns, width)));
  const best = Array.from({ length: old.length + 1 }, () => new Array<number>(next.length + 1).fill(0));
  for (let i = old.length - 1; i >= 0; i--)
    for (let j = next.length - 1; j >= 0; j--) {
      const s = score[i]![j]!;
      best[i]![j] = Math.max(best[i + 1]![j]!, best[i]![j + 1]!, s >= 0.7 ? s + best[i + 1]![j + 1]! : 0);
    }
  const out = next.map(() => -1);
  for (let i = 0, j = 0; i < old.length && j < next.length; ) {
    const s = score[i]![j]!;
    if (s >= 0.7 && best[i]![j] === s + best[i + 1]![j + 1]!) out[j++] = i++;
    else if (best[i]![j] === best[i + 1]![j]) i++;
    else j++;
  }
  return out;
}

const make = (doc: Document, name: string) => doc.createElementNS(W, `w:${name}`) as El;

/** Text einer Zelle ersetzen; Absatzformat und Schrift der ersten Stelle bleiben */
function fill(doc: Document, tc: El, text: string, like?: El) {
  const lines = text.split(/<br\s*\/?>/i).map(plain);
  const paragraphs = kids(tc, 'p');
  const first = paragraphs[0] ?? (tc.appendChild(make(doc, 'p')) as El);
  for (const p of paragraphs.slice(1)) tc.removeChild(p);
  const source = byTag(first, W, 'r').find((r) => byTag(r, W, 't').length) ?? (like && byTag(like, W, 'r').find((r) => byTag(r, W, 't').length));
  const format = source && firstChild(source, W, 'rPr');
  const rPr = format ? (format.cloneNode(true) as El) : undefined;
  for (const c of childEls(first)) if (c.localName !== 'pPr') first.removeChild(c);
  lines.forEach((line, i) => {
    const p = i ? (first.cloneNode(true) as El) : first;
    if (i) {
      for (const c of childEls(p)) if (c.localName !== 'pPr') p.removeChild(c);
      tc.appendChild(p);
    }
    if (!line) return;
    const r = make(doc, 'r');
    if (rPr) r.appendChild(rPr.cloneNode(true));
    if (/^\s*(\*\*|__).*\1\s*$/.test(text) && !(rPr && byTag(rPr, W, 'b').length)) {
      const pr = firstChild(r, W, 'rPr') ?? (r.insertBefore(make(doc, 'rPr'), r.firstChild) as El);
      // Schemareihenfolge: rStyle, rFonts, b …
      pr.insertBefore(make(doc, 'b'), childEls(pr).find((c) => !['rStyle', 'rFonts'].includes(c.localName!)) ?? null);
    }
    const t = make(doc, 't');
    t.setAttributeNS('http://www.w3.org/XML/1998/namespace', 'xml:space', 'preserve');
    t.appendChild(doc.createTextNode(line));
    r.appendChild(t);
    p.appendChild(r);
  });
}

/** Rechts für Zahlen, sonst wie im Absatzformat */
function align(doc: Document, tc: El, numeric: boolean) {
  for (const p of kids(tc, 'p')) {
    const pPr = firstChild(p, W, 'pPr') ?? (p.insertBefore(make(doc, 'pPr'), p.firstChild) as El);
    const jc = firstChild(pPr, W, 'jc');
    if (jc && !['right', 'end', 'left', 'start'].includes(jc.getAttributeNS(W, 'val') ?? '')) continue;
    if (jc) pPr.removeChild(jc);
    if (!numeric) continue;
    const right = make(doc, 'jc');
    right.setAttributeNS(W, 'w:val', 'right');
    pPr.insertBefore(right, childEls(pPr).find((c) => ['textDirection', 'textAlignment', 'textboxTightWrap', 'outlineLvl', 'divId', 'cnfStyle', 'rPr', 'sectPr', 'pPrChange'].includes(c.localName!)) ?? null);
  }
}

/** Breiten neu verteilen: Die Tabelle bleibt so breit wie vorher, und kein Wort soll umbrechen, solange Platz ist */
function spread(widths: (number | null)[], texts: string[][]): number[] {
  const total = widths.reduce<number>((s, w) => s + (w ?? 0), 0);
  const chars = (t: string) => t.length * 112 + 260;
  const least = widths.map((_, x) => Math.max(500, ...texts.map((r) => Math.max(...plain(r[x] ?? '').split(' ').map((w) => chars(w))))));
  const ideal = widths.map((w, x) => w ?? Math.min(total / 3, Math.max(least[x]!, ...texts.map((r) => chars(plain(r[x] ?? ''))))));
  const sum = ideal.reduce((a, b) => a + b, 0);
  if (sum <= total) return ideal.map((w) => Math.round((w * total) / sum));
  // Zuerst dort sparen, wo Luft ist
  const slack = ideal.map((w, x) => Math.max(0, w - least[x]!));
  const spare = slack.reduce((a, b) => a + b, 0);
  const need = sum - total;
  return spare >= need ? ideal.map((w, x) => Math.round(w - (slack[x]! * need) / spare)) : ideal.map((w) => Math.round((w * total) / sum));
}

function setWidths(doc: Document, tbl: El, widths: number[]) {
  const grid = firstChild(tbl, W, 'tblGrid');
  if (grid) {
    for (const c of childEls(grid)) grid.removeChild(c);
    for (const w of widths) {
      const col = make(doc, 'gridCol');
      col.setAttributeNS(W, 'w:w', String(w));
      grid.appendChild(col);
    }
  }
  for (const tr of kids(tbl, 'tr'))
    for (const c of readRow(tr).cells) {
      const w = byTag(c.tc, W, 'tcW')[0];
      if (w?.getAttributeNS(W, 'type') === 'dxa') w.setAttributeNS(W, 'w:w', String(widths.slice(c.from, c.to + 1).reduce((a, b) => a + b, 0)));
    }
}

export interface WordTableResult extends OfficeEditResult {
  rows: string[][];
}

/** rows: die ganze Tabelle, wie sie danach aussehen soll, erste Zeile = Überschriften */
export async function editWordTable(bytes: Uint8Array, target: string | string[][], number?: number): Promise<WordTableResult> {
  const rows = typeof target === 'string' ? markdownRows(target) : target.map((r) => r.map((c) => String(c ?? '')));
  if (rows.length < 2) throw new Error('Gib die ganze Tabelle an: eine Kopfzeile und alle Zeilen, die danach darin stehen sollen.');
  if (rows.some((r) => r.every((c) => /^(\.{2,}|…)?$/.test(c)) && r.some(Boolean))) throw new Error('Kürze nicht mit „…“ ab: Gib alle Zeilen an, die in der Tabelle stehen sollen. Fehlende Zeilen werden gelöscht.');
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file('word/document.xml')?.async('string');
  if (!xml) throw new Error('Das ist keine gültige Word-Datei (word/document.xml fehlt).');
  const doc = parse(xml);
  // Tabellen, in denen nur andere Tabellen stehen, dienen dem Layout
  const tables = byTag(doc, W, 'tbl').filter((t) => !byTag(t, W, 'tbl').length && kids(t, 'tr').length);
  if (!tables.length) throw new Error('In der Datei gibt es keine Tabelle. Eine neue fügst du mit OfficeScript ein (bh.table).');
  const head = (t: El) => readRow(kids(t, 'tr')[0]!).cells.map((c) => c.text);
  const list = () => tables.map((t, i) => `${i + 1}: ${head(t).join(' | ')}`).join('\n');
  const fit = (t: El) => {
    const names = head(t).filter(Boolean);
    const texts = new Set(kids(t, 'tr').slice(1).flatMap((r) => readRow(r).cells.map((c) => plain(c.text).toLowerCase())).filter(Boolean));
    const wanted = rows.slice(1).flat().map((c) => plain(c).toLowerCase()).filter(Boolean);
    return (names.length ? names.filter((h) => rows[0]!.some((n) => same(n, h))).length / names.length : 0) * 2 + (wanted.length ? wanted.filter((c) => texts.has(c)).length / wanted.length : 0);
  };
  let tbl: El;
  if (number !== undefined) {
    if (!tables[number - 1]) throw new Error(`Tabelle ${number} gibt es nicht. Vorhanden:\n${list()}`);
    tbl = tables[number - 1]!;
  } else {
    const scored = tables.map((t) => [t, fit(t)] as const).sort((a, b) => b[1] - a[1]);
    if (scored[0]![1] < 0.6 || (scored[1] && scored[0]![1] - scored[1][1] < 0.05)) throw new Error(`Welche Tabelle ist gemeint? Gib table an:\n${list()}`);
    tbl = scored[0]![0];
  }
  if (byTag(tbl, W, 'vMerge').length) throw new Error('Diese Tabelle hat senkrecht verbundene Zellen. Ändere Texte darin mit OfficeEdit.');

  const trs = kids(tbl, 'tr');
  const old = trs.map(readRow);
  const width = Math.max(...old.map((r) => (r.cells.at(-1)?.to ?? -1) + 1));
  const oldHead = Array.from({ length: width }, (_, x) => old[0]!.cells.find((c) => c.from === x)?.text ?? '');
  const next = rows[0]!;
  const columns = matchColumns(oldHead, next);
  const body = rows.slice(1);
  const pairs = matchRows(old.slice(1), body, columns, width).map((i) => (i < 0 ? -1 : i + 1));
  const kept = new Set(pairs.filter((i) => i >= 0));
  if (!kept.size && old.length > 2) throw new Error('Keine Zeile der angegebenen Tabelle passt zur vorhandenen. Lies die Datei und gib die ganze Tabelle mit den gewünschten Änderungen an.');

  const changes: OfficeEditResult['changes'] = [];
  const line = (r: OldRow) => r.cells.map((c) => c.text).join(' | ');
  const label = (r: OldRow) => short(r.cells.find((c) => c.text && !NUMBER.test(c.text))?.text ?? line(r));

  // 1. Zeilen: gestrichene weg, neue als Kopie einer passenden Nachbarzeile
  old.forEach((r, i) => {
    if (i && !kept.has(i)) {
      changes.push({ where: `Zeile „${label(r)}“ gestrichen`, before: line(r), after: '' });
      tbl.removeChild(r.tr);
    }
  });
  const whole = (r: OldRow) => r.cells.length === width;
  const isTotal = (r: OldRow) => r.cells.some((c) => TOTAL.test(c.text));
  const nearest = (at: number, ok: (r: OldRow) => boolean) =>
    old.map((r, i) => ({ r, d: i <= at ? at - i : i - at - 0.5 })).filter(({ r }, i) => i > 0 && ok(r)).sort((a, b) => a.d - b.d)[0]?.r;
  const result: { row: OldRow; values: string[]; fresh: boolean; before: string }[] = [{ row: old[0]!, values: next, fresh: false, before: line(old[0]!) }];
  let lastOld = 0;
  body.forEach((values, j) => {
    const at = pairs[j]!;
    if (at >= 0) {
      lastOld = at;
      result.push({ row: old[at]!, values, fresh: false, before: line(old[at]!) });
      return;
    }
    const total = values.some((v) => TOTAL.test(plain(v)));
    const pattern = nearest(lastOld, (r) => whole(r) && isTotal(r) === total) ?? nearest(lastOld, whole) ?? old[0]!;
    const tr = pattern.tr.cloneNode(true) as El;
    // Kennungen von Absätzen müssen eindeutig bleiben
    for (const el of [tr, ...byTag(tr, W, 'p')]) for (const a of ['paraId', 'textId']) el.removeAttributeNS('http://schemas.microsoft.com/office/word/2010/wordml', a);
    const previous = result.at(-1)!.row.tr;
    tbl.insertBefore(tr, previous.nextSibling);
    result.push({ row: readRow(tr), values, fresh: true, before: '' });
  });

  // 2. Texte in den vorhandenen Spalten
  result.forEach(({ row, values, fresh }) => {
    const v = valuesFor(row, values, columns, width);
    row.cells.forEach((c, i) => {
      const gone = Array.from({ length: c.to - c.from + 1 }, (_, k) => columns[c.from + k] ?? -1).every((x) => x < 0);
      if (!gone && (fresh || !same(c.text, v[i] ?? ''))) fill(doc, c.tc, v[i] ?? '', row.cells.find((o) => o.text)?.tc);
    });
  });

  // 3. Spalten: gestrichene weg, neue als Kopie der Nachbarspalte
  const added = next.map((_, n) => n).filter((n) => !columns.includes(n));
  const removed = columns.map((n, i) => (n < 0 ? i : -1)).filter((i) => i >= 0);
  const gridCols = firstChild(tbl, W, 'tblGrid') ? kids(firstChild(tbl, W, 'tblGrid')!, 'gridCol').map((c) => Number(c.getAttributeNS(W, 'w')) || 0) : [];
  if (added.length || removed.length) {
    const numeric = new Map(added.map((n) => [n, body.filter((r) => r[n]).length > 0 && body.every((r) => !r[n] || NUMBER.test(plain(r[n]!)))]));
    const full = next.length;
    for (const { row, values } of result) {
      const cells = [...row.cells];
      const byNew = new Map<number, El>();
      for (const c of cells) {
        const targets = [];
        for (let i = c.from; i <= c.to; i++) if ((columns[i] ?? -1) >= 0) targets.push(columns[i]!);
        if (!targets.length) row.tr.removeChild(c.tc);
        else for (const t of targets) byNew.set(t, c.tc);
      }
      for (const n of added) {
        const [left, right] = [byNew.get(n - 1), byNew.get(n + 1)];
        // Mitten in einer verbundenen Zelle wird diese breiter
        if (left && left === right) {
          byNew.set(n, left);
          continue;
        }
        const by = left ?? right ?? kids(row.tr, 'tc')[0];
        if (!by) continue;
        const tc = by.cloneNode(true) as El;
        for (const s of byTag(tc, W, 'gridSpan')) s.parentNode!.removeChild(s);
        fill(doc, tc, values.length === full ? (values[n] ?? '') : '', by);
        align(doc, tc, numeric.get(n)!);
        row.tr.insertBefore(tc, left ? left.nextSibling : by);
        byNew.set(n, tc);
      }
      // Breite verbundener Zellen nachziehen
      for (const tc of new Set(byNew.values())) {
        const n = [...byNew.values()].filter((x) => x === tc).length;
        const s = byTag(tc, W, 'gridSpan')[0];
        if (n > 1) {
          const tcPr = firstChild(tc, W, 'tcPr') ?? (tc.insertBefore(make(doc, 'tcPr'), tc.firstChild) as El);
          const el = s ?? make(doc, 'gridSpan');
          el.setAttributeNS(W, 'w:val', String(n));
          if (!s) tcPr.insertBefore(el, childEls(tcPr).find((c) => !['cnfStyle', 'tcW'].includes(c.localName!)) ?? null);
        } else s?.parentNode?.removeChild(s);
      }
    }
    for (const i of removed) changes.push({ where: `Spalte „${oldHead[i]}“ gestrichen`, before: oldHead[i]!, after: '' });
    for (const n of added) changes.push({ where: `Spalte „${plain(next[n]!)}“ eingefügt`, before: '', after: plain(next[n]!) });
    if (gridCols.length === width && gridCols.every(Boolean)) {
      const kept = next.map((_, n) => { const i = columns.indexOf(n); return i < 0 ? null : gridCols[i]!; });
      const total = gridCols.reduce((a, b) => a + b, 0);
      const have = kept.reduce<number>((s, w) => s + (w ?? 0), 0);
      // Platz gestrichener Spalten zuerst den neuen geben
      const scale = added.length && removed.length ? 1 : have ? total / have : 1;
      setWidths(doc, tbl, spread(kept.map((w) => (w === null ? null : w * scale)), rows));
    }
  }

  for (const { row, fresh, before } of result) {
    const now = readRow(row.tr);
    const after = line(now);
    if (fresh) changes.push({ where: `Zeile „${label(now)}“ eingefügt`, before: '', after });
    else if (before !== after && !added.length && !removed.length) changes.push({ where: `Zeile „${label(now)}“`, before, after });
    else if (before !== after) {
      const rest = row.cells.filter((c) => c.tc.parentNode).some((c) => !same(cellText(c.tc), c.text));
      if (rest) changes.push({ where: `Zeile „${label(now)}“`, before, after });
    }
  }
  if (!changes.length) throw new Error('Die Tabelle steht schon genau so da.');
  zip.file('word/document.xml', serialize(doc));
  // Was gestrichen ist, steht oft auch noch im Betreff oder im Text
  const inside = byTag(tbl, W, 't').map((x) => x.textContent ?? '').join(' ').toLowerCase();
  const outside = byTag(doc, W, 'p').filter((p) => !byTag(tbl, W, 'p').includes(p)).map((p) => byTag(p, W, 't').map((x) => x.textContent ?? '').join(''));
  const left = new Set<string>();
  old.forEach((r, i) => {
    if (!i || kept.has(i)) return;
    const words = (r.cells.find((c) => c.text && !NUMBER.test(c.text))?.text ?? '').split(/[^\p{L}\p{N}]+/u).filter((w) => w.length > 4);
    const stem = words.sort((a, b) => b.length - a.length)[0]?.toLowerCase().replace(/(en|n|e|s)$/, '');
    if (stem && !inside.includes(stem)) for (const p of outside) if (p.toLowerCase().includes(stem)) left.add(short(p));
  });
  const now = kids(tbl, 'tr').map((tr) => readRow(tr).cells.map((c) => c.text));
  return { bytes: await zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' }), changes, warnings: [...checkSums(now), ...(left.size ? [`Das Gestrichene kommt außerhalb der Tabelle noch vor: ${[...left].slice(0, 4).map((p) => `„${p}“`).join(', ')}. Passe das mit replacements an, falls es nicht mehr stimmt.`] : [])], rows: now, grid: now.map((r) => `| ${r.join(' | ')} |`).join('\n') };
}

const amount = (s: string | undefined): number | null => {
  const m = /^[-–−]?\s*[\d.]+(?:,\d+)?/.exec(plain(s ?? '').replace(/^(€|EUR)\s*/, ''));
  if (!m || !NUMBER.test(plain(s ?? ''))) return null;
  const n = Number(m[0].replace(/[–−]/, '-').replace(/[\s.]/g, '').replace(',', '.'));
  return Number.isFinite(n) ? n : null;
};
const euro = (n: number) => n.toLocaleString('de-DE', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

/**
 * Rechenprobe für Positionstabellen: Menge × Preis, Summe, Steuer, Gesamtbetrag. Meldet nur, was sicher falsch ist;
 * bei Rabatten oder unbekanntem Aufbau schweigt sie.
 */
export function checkSums(grid: string[][]): string[] {
  const head = grid[0] ?? [];
  const find = (re: RegExp, not?: RegExp) => head.findIndex((h) => re.test(h) && !not?.test(h));
  const total = find(/gesamt|betrag|summe/i, /einzel/i);
  const unit = find(/einzel|preis|satz/i, /gesamt/i);
  const count = find(/menge|anzahl|stück|stunden|tage/i);
  if (total < 0 || total !== head.length - 1) return [];
  const out: string[] = [];
  let sum = 0;
  let positions = 0;
  let net: number | null = null;
  let tax: number | null = null;
  for (const r of grid.slice(1)) {
    const value = amount(r.at(-1));
    const text = r.slice(0, -1).filter(Boolean).join(' ');
    if (value === null) continue;
    if (/rabatt|nachlass|skonto|abzgl|abzüglich|anzahlung|versand/i.test(text) && r.length < head.length) return out;
    const vat = /(\d+(?:[.,]\d+)?)\s*%/.exec(text);
    if (/mwst|ust\b|umsatzsteuer|mehrwertsteuer/i.test(text) && vat && !/^\s*(gesamt|brutto|end)/i.test(text)) {
      net ??= sum;
      tax = value;
      const should = Math.round(net * Number(vat[1]!.replace(',', '.'))) / 100;
      if (Math.abs(should - value) > 0.02) out.push(`Rechenprobe „${text}“: ${vat[1]} % von ${euro(net)} sind ${euro(should)}, in der Tabelle steht ${euro(value)}.`);
    } else if (TOTAL.test(text)) {
      const should: number = tax !== null && net !== null ? net + tax : (net ?? sum);
      if (positions && Math.abs(should - value) > 0.02) out.push(`Rechenprobe „${text}“: Es müssten ${euro(should)} sein, in der Tabelle steht ${euro(value)}.`);
      if (tax === null) net = value;
    } else {
      positions++;
      sum += value;
      const [q, u] = [amount(r[count]), amount(r[unit])];
      if (r.length === head.length && count >= 0 && unit >= 0 && q !== null && u !== null && !head.some((h) => /rabatt/i.test(h)) && Math.abs(q * u - value) > 0.02) out.push(`Rechenprobe „${text.slice(0, 60)}“: ${q.toLocaleString('de-DE')} × ${euro(u)} sind ${euro(q * u)}, in der Tabelle steht ${euro(value)}.`);
    }
  }
  return out;
}
