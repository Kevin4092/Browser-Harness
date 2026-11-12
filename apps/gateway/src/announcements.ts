import crypto from 'node:crypto';
import type { Announcement } from '@bh/model-client';

/** Prüft eine Ankündigungsliste; null bei ungültiger Eingabe. */
export function validateAnnouncements(v: unknown): Announcement[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > 20) return null;
  const out: Announcement[] = [];
  for (const a of v) {
    if (!a || typeof a.text !== 'string' || !a.text.trim() || a.text.length > 1000) return null;
    const level = ['info', 'warnung', 'wichtig'].includes(a.level) ? a.level : 'info';
    out.push({
      id: typeof a.id === 'string' && a.id && a.id.length <= 64 ? a.id : crypto.randomUUID(),
      text: a.text.trim(),
      level,
      ...(typeof a.until === 'number' && Number.isFinite(a.until) ? { until: a.until } : {}),
      ...(a.dismissible === false ? { dismissible: false } : {}),
    });
  }
  return out;
}
