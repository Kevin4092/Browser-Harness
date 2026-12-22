import { describe, expect, it } from 'vitest';
import { MemoryKV } from '../src/agent/stores/kv';
import { dueTasks, formatWhen, isMissed, nextRunAfter, repeatLabel, ScheduleStore, type ScheduledTask } from '../src/agent/stores/schedules';

const at = (y: number, mo: number, d: number, h = 0, mi = 0) => new Date(y, mo - 1, d, h, mi).getTime();

describe('Geplante Aufgaben: Termine', () => {
  it('täglich: heute, wenn die Uhrzeit noch kommt, sonst morgen', () => {
    expect(nextRunAfter({ kind: 'daily' }, '09:00', at(2026, 12, 5, 8, 0))).toBe(at(2026, 12, 5, 9, 0));
    expect(nextRunAfter({ kind: 'daily' }, '09:00', at(2026, 12, 5, 9, 0))).toBe(at(2026, 12, 6, 9, 0));
  });

  it('werktags überspringt das Wochenende', () => {
    // 05.12.2026 ist ein Samstag
    expect(nextRunAfter({ kind: 'weekdays' }, '7:30', at(2026, 12, 5, 12))).toBe(at(2026, 12, 7, 7, 30));
  });

  it('wöchentlich am Montag', () => {
    expect(nextRunAfter({ kind: 'weekly', day: 1 }, '09:00', at(2026, 12, 7, 9, 30))).toBe(at(2026, 12, 14, 9, 0));
  });

  it('monatlich am 31. nimmt in kurzen Monaten den letzten Tag', () => {
    expect(nextRunAfter({ kind: 'monthly', day: 31 }, '18:00', at(2027, 2, 1))).toBe(at(2027, 2, 28, 18, 0));
    expect(nextRunAfter({ kind: 'monthly', day: 1 }, '08:00', at(2026, 12, 5))).toBe(at(2027, 1, 1, 8, 0));
  });

  it('Beschriftungen', () => {
    expect(repeatLabel({ kind: 'weekly', day: 1 }, '09:00')).toBe('Jeden Montag um 9:00 Uhr');
    expect(formatWhen(at(2026, 12, 6, 9), at(2026, 12, 5, 10))).toBe('morgen 9:00');
    expect(formatWhen(at(2026, 12, 7, 9), at(2026, 12, 5, 10))).toBe('Mo 07.12. 9:00');
  });
});

describe('Geplante Aufgaben: fällig und verpasst', () => {
  const task = (p: Partial<ScheduledTask>): ScheduledTask => ({
    id: 'g1',
    name: 'Wochenbericht',
    prompt: 'x',
    repeat: { kind: 'daily' },
    time: '09:00',
    folder: null,
    mode: 'ask',
    catchUp: true,
    enabled: true,
    nextRun: at(2026, 12, 5, 9),
    created: 0,
    ...p,
  });

  it('nur aktive, erreichte Termine, ältester zuerst', () => {
    const now = at(2026, 12, 5, 9, 1);
    const list = [task({ id: 'b', nextRun: at(2026, 12, 5, 9) }), task({ id: 'a', nextRun: at(2026, 12, 4, 9) }), task({ id: 'c', enabled: false, nextRun: 0 }), task({ id: 'd', nextRun: at(2026, 12, 6, 9) })];
    expect(dueTasks(list, now).map((t) => t.id)).toEqual(['a', 'b']);
  });

  it('verpasst erst nach einer Viertelstunde Verspätung', () => {
    expect(isMissed(task({}), at(2026, 12, 5, 9, 10))).toBe(false);
    expect(isMissed(task({}), at(2026, 12, 5, 9, 20))).toBe(true);
  });

  it('Ablage speichert, ersetzt und löscht', async () => {
    const s = new ScheduleStore(new MemoryKV());
    await s.save(task({ id: 'a' }));
    await s.save(task({ id: 'b' }));
    await s.save(task({ id: 'a', name: 'Neu' }));
    expect((await s.list()).map((t) => t.name)).toEqual(['Neu', 'Wochenbericht']);
    expect(await s.delete('a')).toHaveLength(1);
  });
});
