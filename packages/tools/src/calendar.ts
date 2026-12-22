/** Termine und Fristen als Kalenderdatei (.ics, RFC 5545) für Outlook, Thunderbird und andere. */
import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';

interface EventInput {
  title: string;
  start: string;
  end?: string;
  offset?: string;
  reminders?: string[];
  location?: string;
  description?: string;
  repeat?: 'täglich' | 'wöchentlich' | 'monatlich' | 'jährlich';
  until?: string;
}

interface CalendarInput {
  events: EventInput[];
  output_path: string;
  overwrite?: boolean;
}

const UNITS: Record<string, 'min' | 'h' | 'd' | 'w' | 'm' | 'y'> = { minute: 'min', minuten: 'min', stunde: 'h', stunden: 'h', tag: 'd', tage: 'd', tagen: 'd', woche: 'w', wochen: 'w', monat: 'm', monate: 'm', monaten: 'm', jahr: 'y', jahre: 'y', jahren: 'y' };
const FREQ = { täglich: 'DAILY', wöchentlich: 'WEEKLY', monatlich: 'MONTHLY', jährlich: 'YEARLY' };

const pad = (n: number, len = 2) => String(n).padStart(len, '0');

/** Uhrzeiten sind Ortszeit; gerechnet wird in UTC, damit die Zeitzone des Rechners keine Rolle spielt */
function parseWhen(s: string, field: string): { date: Date; allDay: boolean } {
  const m = /^\s*(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2})?)?\s*$/.exec(s);
  const date = m ? new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +(m[4] ?? 0), +(m[5] ?? 0))) : null;
  if (!m || !date || date.getUTCMonth() !== +m[2]! - 1 || date.getUTCDate() !== +m[3]! || +(m[4] ?? 0) > 23 || +(m[5] ?? 0) > 59) throw new Error(`${field}: „${s}“ ist kein gültiges Datum. Schreibe 2026-12-31 oder 2026-12-31T14:00.`);
  return { date, allDay: m[4] === undefined };
}

function parseSpan(s: string, field: string): { sign: number; n: number; unit: 'min' | 'h' | 'd' | 'w' | 'm' | 'y' } {
  const m = /^\s*([+\-–−]?)\s*(\d+)\s*(\p{L}+)\s*$/u.exec(s);
  const unit = m && UNITS[m[3]!.toLowerCase()];
  if (!m || !unit) throw new Error(`${field}: „${s}“ verstehe ich nicht. Beispiele: "-3 Monate", "+14 Tage", "2 Wochen".`);
  return { sign: m[1] && m[1] !== '+' ? -1 : 1, n: Number(m[2]), unit };
}

/**
 * Verschiebt um Tage, Wochen, Monate oder Jahre. Rückwärts ab dem Monatsletzten landet man wieder auf dem Monatsletzten:
 * drei Monate zum 30.06. heißt, dass die Kündigung am 31.03. da sein muss.
 */
export function shiftDate(date: Date, offset: string): Date {
  const { sign, n, unit } = parseSpan(offset, 'offset');
  const out = new Date(date);
  if (unit === 'min') out.setUTCMinutes(out.getUTCMinutes() + sign * n);
  else if (unit === 'h') out.setUTCHours(out.getUTCHours() + sign * n);
  else if (unit === 'd' || unit === 'w') out.setUTCDate(out.getUTCDate() + sign * n * (unit === 'w' ? 7 : 1));
  else {
    const day = date.getUTCDate();
    const lastOf = (d: Date) => new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0)).getUTCDate();
    out.setUTCDate(1);
    out.setUTCMonth(out.getUTCMonth() + sign * n * (unit === 'y' ? 12 : 1));
    out.setUTCDate(sign < 0 && day === lastOf(date) ? lastOf(out) : Math.min(day, lastOf(out)));
  }
  return out;
}

const text = (s: string) => s.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,').replace(/\r?\n/g, '\\n');
const compact = (d: Date) => `${d.getUTCFullYear()}${pad(d.getUTCMonth() + 1)}${pad(d.getUTCDate())}`;
const stamp = (d: Date) => `${compact(d)}T${pad(d.getUTCHours())}${pad(d.getUTCMinutes())}${pad(d.getUTCSeconds())}`;

/** Zeilen dürfen höchstens 75 Bytes lang sein, danach geht es eingerückt weiter */
function fold(line: string): string {
  const enc = new TextEncoder();
  const out: string[] = [];
  let cur = '';
  let size = 0;
  for (const ch of line) {
    const n = enc.encode(ch).length;
    if (size + n > 74) {
      out.push(cur);
      cur = '';
      size = 0;
    }
    cur += ch;
    size += n;
  }
  return [...out, cur].join('\r\n ');
}

const TIMEZONE = ['BEGIN:VTIMEZONE', 'TZID:Europe/Berlin', 'BEGIN:DAYLIGHT', 'TZOFFSETFROM:+0100', 'TZOFFSETTO:+0200', 'TZNAME:CEST', 'DTSTART:19700329T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=-1SU', 'END:DAYLIGHT', 'BEGIN:STANDARD', 'TZOFFSETFROM:+0200', 'TZOFFSETTO:+0100', 'TZNAME:CET', 'DTSTART:19701025T030000', 'RRULE:FREQ=YEARLY;BYMONTH=10;BYDAY=-1SU', 'END:STANDARD', 'END:VTIMEZONE'];

/** Vorlauf der Erinnerung; bei ganztägigen Terminen um 9 Uhr statt um Mitternacht */
function trigger(reminder: string, allDay: boolean): string {
  const { n, unit } = parseSpan(reminder, 'reminders');
  if (unit === 'm' || unit === 'y') throw new Error('reminders: Gib Tage oder Wochen an, z. B. "30 Tage".');
  const minutes = n * { min: 1, h: 60, d: 1440, w: 10_080 }[unit] - (allDay && unit !== 'min' && unit !== 'h' ? 540 : 0);
  const abs = Math.abs(minutes);
  return `${minutes > 0 ? '-' : ''}P${Math.floor(abs / 1440)}DT${Math.floor((abs % 1440) / 60)}H${abs % 60}M`;
}

interface Planned {
  input: EventInput;
  allDay: boolean;
  start: Date;
  /** Ganztägig: letzter Tag einschließlich */
  end: Date;
  line: string;
}

const DAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];
const show = (d: Date, allDay: boolean) => `${DAYS[d.getUTCDay()]}, ${pad(d.getUTCDate())}.${pad(d.getUTCMonth() + 1)}.${d.getUTCFullYear()}${allDay ? '' : `, ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())} Uhr`}`;

function planEvent(e: EventInput, n: number): Planned {
  const where = `Termin ${n + 1}`;
  if (!e?.title?.trim() || !e.start) throw new Error(`${where}: title und start sind nötig.`);
  const { date, allDay } = parseWhen(e.start, `${where}, start`);
  const start = e.offset ? shiftDate(date, e.offset) : date;
  let end = allDay ? start : new Date(start.getTime() + 3_600_000);
  if (e.end) {
    if (e.offset) throw new Error(`${where}: end und offset lassen sich nicht zusammen angeben.`);
    const parsed = parseWhen(e.end, `${where}, end`);
    if (parsed.allDay !== allDay) throw new Error(`${where}: start und end brauchen beide eine Uhrzeit oder beide keine.`);
    end = parsed.date;
    if (end < start || (!allDay && +end === +start)) throw new Error(`${where}: end liegt nicht nach start.`);
  }
  if (e.repeat && !FREQ[e.repeat]) throw new Error(`${where}: repeat kann täglich, wöchentlich, monatlich oder jährlich sein.`);
  if (e.until) parseWhen(e.until, `${where}, until`);
  for (const r of e.reminders ?? []) trigger(r, allDay);
  const weekend = !e.repeat && [0, 6].includes(start.getUTCDay());
  const line = [
    `${e.title}: ${show(start, allDay)}${+end !== +start && e.end ? ` bis ${show(end, allDay)}` : ''}`,
    e.offset && `berechnet: ${show(date, allDay)} ${e.offset}`,
    e.repeat && `${e.repeat}${e.until ? ` bis ${show(parseWhen(e.until, 'until').date, true)}` : ''}`,
    e.reminders?.length && `Erinnerung ${e.reminders.join(' und ')} vorher`,
    weekend && 'fällt auf ein Wochenende',
  ].filter(Boolean).join('; ');
  return { input: e, allDay, start, end, line };
}

export function buildIcs(events: EventInput[], now = new Date(), uid: () => string = () => crypto.randomUUID()): { ics: string; lines: string[] } {
  const planned = events.map(planEvent);
  const out = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Browser Harness//Termine//DE', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH'];
  if (planned.some((p) => !p.allDay)) out.push(...TIMEZONE);
  for (const { input: e, allDay, start, end } of planned) {
    const when = (name: string, d: Date) => (allDay ? `${name};VALUE=DATE:${compact(d)}` : `${name};TZID=Europe/Berlin:${stamp(d)}`);
    out.push('BEGIN:VEVENT', `UID:${uid()}`, `DTSTAMP:${stamp(now)}Z`, when('DTSTART', start), when('DTEND', allDay ? shiftDate(end, '+1 Tag') : end), `SUMMARY:${text(e.title.trim())}`);
    if (e.location) out.push(`LOCATION:${text(e.location)}`);
    if (e.description) out.push(`DESCRIPTION:${text(e.description)}`);
    if (e.repeat) out.push(`RRULE:FREQ=${FREQ[e.repeat]}${e.until ? `;UNTIL=${compact(parseWhen(e.until, 'until').date)}${allDay ? '' : 'T215959Z'}` : ''}`);
    // Fristen sollen den Tag im Kalender nicht als belegt anzeigen
    if (allDay) out.push('TRANSP:TRANSPARENT', 'X-MICROSOFT-CDO-BUSYSTATUS:FREE');
    for (const r of e.reminders ?? []) out.push('BEGIN:VALARM', 'ACTION:DISPLAY', `DESCRIPTION:${text(e.title.trim())}`, `TRIGGER:${trigger(r, allDay)}`, 'END:VALARM');
    out.push('END:VEVENT');
  }
  out.push('END:VCALENDAR');
  return { ics: `${out.map(fold).join('\r\n')}\r\n`, lines: planned.map((p) => p.line) };
}

const exists = async (i: CalendarInput, ctx: ToolContext) => !!(await ctx.fs.stat(normalizePath(i.output_path)));

export const CalendarTool: Tool<CalendarInput> = {
  name: 'Calendar',
  label: 'Termine für den Kalender',
  kind: 'write',
  description: `Erstellt eine Kalenderdatei (.ics) mit Terminen und Fristen zum Übernehmen in Outlook oder andere Kalender.
- start: "2026-12-31" (ganztägig, richtig für Fristen) oder "2026-12-31T14:00" (deutsche Ortszeit, ohne end eine Stunde).
- offset rechnet eine Frist aus, statt dass du selbst rechnest: Vertragsende 31.12.2026 mit drei Monaten Kündigungsfrist = start "2026-12-31", offset "-3 Monate". Rechnung mit 14 Tagen Zahlungsziel = start Rechnungsdatum, offset "+14 Tage".
- reminders: z. B. ["14 Tage", "1 Tag"]. repeat: täglich, wöchentlich, monatlich, jährlich; until = letzter Tag.
- Schreibe in description die Fundstelle, z. B. "§ 8 Abs. 2, Mietvertrag.pdf".
- Nenne dem Nutzer die berechneten Daten und bitte ihn, Fristen zu prüfen. Feiertage werden nicht berücksichtigt.`,
  parameters: {
    type: 'object',
    properties: {
      events: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            title: { type: 'string' },
            start: { type: 'string' },
            end: { type: 'string', description: 'Ganztägig: letzter Tag einschließlich' },
            offset: { type: 'string' },
            reminders: { type: 'array', items: { type: 'string' } },
            location: { type: 'string' },
            description: { type: 'string' },
            repeat: { type: 'string', enum: Object.keys(FREQ) },
            until: { type: 'string' },
          },
          required: ['title', 'start'],
        },
      },
      output_path: { type: 'string', description: 'Zieldatei, z. B. "Fristen Mietvertrag.ics"' },
      overwrite: { type: 'boolean', description: 'Vorhandene Datei ersetzen' },
    },
    required: ['events', 'output_path'],
  },
  paths: (i) => [i.output_path],
  title: (i) => basename(i.output_path),
  async validate(i, ctx) {
    if (extname(i.output_path) !== 'ics') return 'output_path muss auf .ics enden.';
    if (!i.events.length) return 'events ist leer.';
    buildIcs(i.events);
    return !i.overwrite && (await exists(i, ctx)) ? `${i.output_path} gibt es schon. Wähle einen anderen Namen oder setze overwrite: true, wenn der Nutzer das möchte.` : null;
  },
  async preview(i, ctx) {
    return { type: 'binary', path: normalizePath(i.output_path), summary: buildIcs(i.events).lines.map((l) => `- ${l}`).join('\n'), exists: await exists(i, ctx) };
  },
  async run(i, ctx) {
    let r: ReturnType<typeof buildIcs>;
    try {
      r = buildIcs(i.events);
    } catch (e) {
      return errorResult((e as Error).message);
    }
    const p = normalizePath(i.output_path);
    await ctx.workspace.write(p, r.ics);
    return {
      content: `${p} erstellt mit ${r.lines.length === 1 ? '1 Termin' : `${r.lines.length} Terminen`}:\n${r.lines.map((l) => `- ${l}`).join('\n')}\n\nIn Outlook übernehmen: Datei > Öffnen und Exportieren > Importieren/Exportieren > iCalendar-Datei, dann „Importieren“. Ein Doppelklick auf die Datei zeigt mehrere Termine als eigenen Kalender an.`,
      display: { type: 'files', paths: [p] },
    };
  },
};
