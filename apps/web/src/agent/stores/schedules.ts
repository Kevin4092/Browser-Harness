/**
 * Geplante Aufgaben: wiederkehrende Aufträge („jeden Montag um 9 den Wochenbericht“).
 * Sie laufen im Browser und deshalb nur, solange der Tab offen ist. Verpasste Termine
 * werden beim nächsten Öffnen einmal nachgeholt (wenn gewünscht), nicht mehrfach.
 */
import type { PermissionMode } from '@bh/agent-core';
import type { KV } from './kv';

export type Repeat = { kind: 'daily' } | { kind: 'weekdays' } | { kind: 'weekly'; day: number } | { kind: 'monthly'; day: number };

export interface ScheduledTask {
  id: string;
  name: string;
  prompt: string;
  repeat: Repeat;
  /** Uhrzeit „HH:MM“ in Ortszeit */
  time: string;
  /** Ordner, in dem die Aufgabe arbeitet (null: ohne Ordner) */
  folder: { id: string; name: string; kind: 'native' | 'demo' } | null;
  mode: PermissionMode;
  /** Verpasste Termine beim nächsten Öffnen nachholen */
  catchUp: boolean;
  enabled: boolean;
  /** nächster Termin (ms) */
  nextRun: number;
  lastRun?: { at: number; sessionId?: string; caughtUp?: boolean; skipped?: boolean };
  created: number;
}

/** Ab so viel Verspätung gilt ein Termin als verpasst (Rechner schlief, Tab war zu) */
export const MISSED_AFTER_MS = 15 * 60_000;

export const WEEKDAYS = ['Sonntag', 'Montag', 'Dienstag', 'Mittwoch', 'Donnerstag', 'Freitag', 'Samstag'];

function parseTime(time: string): [number, number] {
  const m = /^(\d{1,2}):(\d{2})$/.exec(time.trim());
  if (!m) return [9, 0];
  return [Math.min(23, Number(m[1])), Math.min(59, Number(m[2]))];
}

function matches(repeat: Repeat, d: Date): boolean {
  const wd = d.getDay();
  switch (repeat.kind) {
    case 'daily':
      return true;
    case 'weekdays':
      return wd >= 1 && wd <= 5;
    case 'weekly':
      return wd === repeat.day;
    case 'monthly': {
      // 31. im Februar → letzter Tag des Monats
      const last = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate();
      return d.getDate() === Math.min(repeat.day, last);
    }
  }
}

/** Nächster Termin strikt nach `after` (ms), in Ortszeit */
export function nextRunAfter(repeat: Repeat, time: string, after: number): number {
  const [h, m] = parseTime(time);
  const start = new Date(after);
  for (let i = 0; i < 400; i++) {
    const c = new Date(start.getFullYear(), start.getMonth(), start.getDate() + i, h, m, 0, 0);
    if (c.getTime() > after && matches(repeat, c)) return c.getTime();
  }
  return after + 24 * 3600_000;
}

export function repeatLabel(repeat: Repeat, time: string): string {
  const [h, m] = parseTime(time);
  const t = `${h}:${String(m).padStart(2, '0')} Uhr`;
  switch (repeat.kind) {
    case 'daily':
      return `Täglich um ${t}`;
    case 'weekdays':
      return `Montags bis freitags um ${t}`;
    case 'weekly':
      return `Jeden ${WEEKDAYS[repeat.day]} um ${t}`;
    case 'monthly':
      return `Jeden Monat am ${repeat.day}. um ${t}`;
  }
}

/** „heute 9:00“, „morgen 9:00“, „Mo 08.12. 9:00“ */
export function formatWhen(ms: number, now = Date.now()): string {
  const d = new Date(ms);
  const time = `${d.getHours()}:${String(d.getMinutes()).padStart(2, '0')}`;
  const day = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  const diff = Math.round((day(d) - day(new Date(now))) / 86_400_000);
  if (diff === 0) return `heute ${time}`;
  if (diff === 1) return `morgen ${time}`;
  if (diff === -1) return `gestern ${time}`;
  return `${WEEKDAYS[d.getDay()]!.slice(0, 2)} ${String(d.getDate()).padStart(2, '0')}.${String(d.getMonth() + 1).padStart(2, '0')}. ${time}`;
}

/** Fällige Aufgaben: aktiv und Termin erreicht */
export function dueTasks(tasks: ScheduledTask[], now: number): ScheduledTask[] {
  return tasks.filter((t) => t.enabled && t.nextRun <= now).sort((a, b) => a.nextRun - b.nextRun);
}

export function isMissed(t: ScheduledTask, now: number): boolean {
  return now - t.nextRun > MISSED_AFTER_MS;
}

export function newScheduleId(): string {
  return `g_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`;
}

const LIST = 'list';

export class ScheduleStore {
  constructor(private kv: KV) {}

  async list(): Promise<ScheduledTask[]> {
    return (await this.kv.get<ScheduledTask[]>(LIST)) ?? [];
  }

  async save(task: ScheduledTask): Promise<ScheduledTask[]> {
    const list = await this.list();
    const next = list.some((t) => t.id === task.id) ? list.map((t) => (t.id === task.id ? task : t)) : [...list, task];
    await this.kv.set(LIST, next);
    return next;
  }

  async delete(id: string): Promise<ScheduledTask[]> {
    const next = (await this.list()).filter((t) => t.id !== id);
    await this.kv.set(LIST, next);
    return next;
  }
}
