import type { OwnUsage } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import { loadQuota, quotaLine, quotaView, quotaWarning } from '../src/state/features/quota';

function usage(used: number, limit = 2_000_000, day = '2026-11-28'): OwnUsage {
  return { day, limit, used, remaining: limit > 0 ? Math.max(0, limit - used) : null, resetsAt: '2026-11-28T23:00:00.000Z' };
}

function memoryStorage() {
  const data = new Map<string, string>();
  return {
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => void data.set(k, v),
  };
}

const lockedStorage = {
  getItem: (): string | null => {
    throw new Error('gesperrt');
  },
  setItem: (): void => {
    throw new Error('gesperrt');
  },
};

describe('quotaView (Statusleiste)', () => {
  it('Anzeige und Titel', () => {
    expect(quotaView(usage(760_000))).toMatchObject({ percent: 62, label: 'Heute noch 62 %', low: false, exhausted: false });
    expect(quotaView(usage(1_200_000))!.title).toBe('1,2 Mio. von 2 Mio. Token verbraucht. Neues Kontingent ab morgen.');
    expect(quotaView(usage(500, 5_000))!.title).toBe('500 von 5 Tsd. Token verbraucht. Neues Kontingent ab morgen.');
  });

  it('kein Eintrag ohne Wert oder bei unbegrenztem Kontingent', () => {
    expect(quotaView(null)).toBeNull();
    expect(quotaView(usage(10, 0))).toBeNull();
  });

  it('rundet ab, zeigt aber nie 0 %, solange noch etwas übrig ist', () => {
    expect(quotaView(usage(0, 100))!.percent).toBe(100);
    expect(quotaView(usage(1, 1_000_000))!.percent).toBe(99);
    expect(quotaView(usage(999_999, 1_000_000))).toMatchObject({ percent: 1, exhausted: false });
    expect(quotaView(usage(1_000_000, 1_000_000))).toMatchObject({ percent: 0, exhausted: true });
    expect(quotaView(usage(1_500_000, 1_000_000))).toMatchObject({ percent: 0, exhausted: true });
  });

  it('knapp erst unter 20 %', () => {
    expect(quotaView(usage(80, 100))!.low).toBe(false);
    expect(quotaView(usage(801, 1000))).toMatchObject({ low: true, percent: 19 });
  });
});

describe('quotaLine (/kosten)', () => {
  it('nennt den Wert', () => {
    expect(quotaLine(usage(760_000))).toBe('**Tageskontingent:** Heute noch 62 %. 760 Tsd. von 2 Mio. Token verbraucht. Neues Kontingent ab morgen.');
  });

  it('nennt das aufgebrauchte Kontingent', () => {
    expect(quotaLine(usage(100, 100))).toBe('**Tageskontingent:** Heute noch 0 %. 100 von 100 Token verbraucht. Neues Kontingent ab morgen.');
  });

  it('nichts bei unbegrenzt oder unbekannt', () => {
    expect(quotaLine(usage(10, 0))).toBeNull();
    expect(quotaLine(null)).toBeNull();
  });
});

describe('quotaWarning (einmal am Tag)', () => {
  const text = 'Dein Tageskontingent ist fast aufgebraucht (noch 18 %).';

  it('unter 20 % genau einmal je Tag', () => {
    const storage = memoryStorage();
    expect(quotaWarning(usage(82, 100), storage)).toBe(text);
    expect(quotaWarning(usage(82, 100), storage)).toBeNull();
    expect(quotaWarning(usage(95, 100), storage)).toBeNull();
    expect(quotaWarning(usage(82, 100, '2026-11-29'), storage)).toBe(text);
  });

  it('nicht bei genug Rest, nicht bei 0, nicht bei unbegrenzt', () => {
    const storage = memoryStorage();
    expect(quotaWarning(usage(80, 100), storage)).toBeNull();
    expect(quotaWarning(usage(100, 100), storage)).toBeNull(); // dafür gibt es den Hinweis über der Eingabe
    expect(quotaWarning(usage(10, 0), storage)).toBeNull();
    expect(quotaWarning(null, storage)).toBeNull();
    // nichts davon hat den Tag verbraucht
    expect(quotaWarning(usage(82, 100), storage)).toBe(text);
  });

  it('ohne nutzbaren Speicher einmal je Seitenaufruf', () => {
    expect(quotaWarning(usage(82, 100, '2027-01-01'), lockedStorage)).toBe(text);
    expect(quotaWarning(usage(82, 100, '2027-01-01'), lockedStorage)).toBeNull();
  });
});

describe('loadQuota', () => {
  it('liefert die Antwort des Gateways', async () => {
    const q = usage(1);
    await expect(loadQuota({ ownUsage: async () => q })).resolves.toBe(q);
  });

  it('null bei Fehler oder unbrauchbarer Antwort', async () => {
    await expect(loadQuota({ ownUsage: async () => Promise.reject(new Error('weg')) })).resolves.toBeNull();
    await expect(loadQuota({ ownUsage: async () => ({}) as OwnUsage })).resolves.toBeNull();
  });
});
