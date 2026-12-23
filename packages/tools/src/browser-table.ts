/** Tabellen von Webseiten in Zahlen, Beträge und Daten übersetzen, damit Excel damit rechnen kann. */
import type { SheetCell } from '@bh/agent-core';

export interface TypedColumn {
  kind: 'text' | 'number' | 'date';
  cells: SheetCell[];
  /** Summe bei Zahlenspalten */
  sum?: number;
  format?: string;
}

const EMPTY = /^(?:|-|–|—|k\. ?a\.|n\/a)$/i;
const UNIT = /^(€|EUR|\$|USD|£|GBP|CHF|%)$/;

/** „1.145,50 €“, „-3 %“, „1,145.50“; null, wenn es keine Zahl ist */
export function parseNumber(text: string, english: boolean): { value: number; unit: string; decimals: number } | null {
  const m = /^([+\-−–]?)\s*(€|EUR|\$|USD|£|GBP|CHF)?\s*([+\-−–]?)([\d.,'’\u00a0\u202f ]*\d)\s*(€|EUR|\$|USD|£|GBP|CHF|%)?$/.exec(text.trim());
  if (!m) return null;
  const raw = m[4]!.replace(/[\s'’\u00a0\u202f]/g, '');
  const [group, point] = english ? [',', '.'] : ['.', ','];
  const [whole, fraction, ...more] = raw.split(point);
  if (more.length || !whole || fraction?.includes(group)) return null;
  const parts = whole.split(group);
  if (parts.length > 1 && (parts[0]!.length > 3 || !parts[0] || parts.slice(1).some((p) => p.length !== 3))) return null;
  // Führende Nullen gehören zu Nummern, nicht zu Zahlen
  if (/^0\d/.test(whole)) return null;
  const value = Number(`${parts.join('')}.${fraction ?? 0}`) * (/[-−–]/.test(m[1]! + m[3]!) ? -1 : 1);
  return Number.isFinite(value) && whole.length < 16 ? { value, unit: m[2] ?? m[5] ?? '', decimals: fraction?.length ?? 0 } : null;
}

function parseDate(text: string): string | null {
  const de = /^(\d{1,2})\.(\d{1,2})\.(\d{4})$/.exec(text.trim());
  const [y, m, d] = de ? [de[3]!, de[2]!, de[1]!] : (/^(\d{4})-(\d{2})-(\d{2})$/.exec(text.trim())?.slice(1) ?? []);
  if (!y || !m || !d) return null;
  const iso = `${y}-${m.padStart(2, '0')}-${d.padStart(2, '0')}`;
  const t = new Date(`${iso}T00:00:00Z`);
  return Number.isNaN(t.getTime()) || t.toISOString().slice(0, 10) !== iso ? null : iso;
}

/** Eine Spalte gilt nur dann als Zahl oder Datum, wenn jeder gefüllte Wert passt: sonst bleibt alles, wie es dastand */
export function typedColumn(head: string, values: string[], english: boolean): TypedColumn {
  const filled = values.filter((v) => !EMPTY.test(v.trim()));
  const text = (): TypedColumn => ({ kind: 'text', cells: values });
  if (!filled.length) return text();
  if (filled.every((v) => parseDate(v))) return { kind: 'date', cells: values.map((v) => parseDate(v) ?? v) };
  if (/\b(nr|nummer|no|id|plz|telefon|tel|konto|iban|ean|code)\b|nummer|nr\./i.test(head)) return text();
  const parsed = values.map((v) => (EMPTY.test(v.trim()) ? undefined : parseNumber(v, english)));
  if (parsed.some((p) => p === null)) return text();
  const numbers = parsed.filter((p) => !!p);
  const units = new Set(numbers.map((p) => p.unit));
  // Gemischte Währungen lassen sich nicht zusammenzählen
  if (units.size > 1) return text();
  const unit = [...units][0]!;
  const decimals = Math.max(...numbers.map((p) => p.decimals));
  const percent = unit === '%';
  const digits = decimals ? `.${'0'.repeat(Math.min(decimals, 6))}` : '';
  const format = percent ? `0${digits}%` : `#,##0${digits}${UNIT.test(unit) ? ` "${unit === 'EUR' ? '€' : unit}"` : ''}`;
  const cells: SheetCell[] = parsed.map((p, i) => (p ? { v: percent ? Math.round(p.value * 1e8) / 1e10 : p.value, z: format } : values[i]!));
  return { kind: 'number', cells, format, ...(percent ? {} : { sum: Math.round(numbers.reduce((s, p) => s + p.value, 0) * 1e6) / 1e6 }) };
}
