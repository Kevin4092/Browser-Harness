import { readFileSync } from 'node:fs';
import { describe, expect, it, vi } from 'vitest';
import { DEFAULT_SETTINGS, sanitizeSettings } from '../src/agent/stores/settings';

// Der AppController braucht Browser und Worker; die Logik bekommt ihn als Parameter.
vi.mock('../src/state/app', () => ({ app: {} }));

import { isAbortKey, stepText,
  TOUR_STEPS,
  answerOffer,
  handleTourKey,
  isTourBlocked,
  placeCard,
  runTour,
  stepAfter,
  stepCounter,
  tourStartDecision,
  type TourHost,
} from '../src/state/features/tour';

function fakeHost(over: { folders?: number; messages?: number; running?: boolean; tour?: { step: number } | null; demo?: () => Promise<void> } = {}) {
  const log: string[] = [];
  const host: TourHost = {
    state: {
      folders: Array.from({ length: over.folders ?? 0 }, (_, i) => ({ id: `f${i}` })),
      session: { messages: Array.from({ length: over.messages ?? 0 }, () => ({})) },
      live: { running: over.running ?? false },
      tour: over.tour ?? null,
    },
    startDemo: over.demo ?? (async () => void log.push('demo')),
    go: (view) => void log.push(`go:${view}`),
    updateSettings: async (patch) => void log.push(`settings:${JSON.stringify(patch)}`),
    feature: {
      set: (patch) => {
        log.push(`set:${JSON.stringify(patch)}`);
        Object.assign(host.state, patch);
      },
    },
  };
  return { host, log };
}

describe('Startbedingung', () => {
  it('neuer Nutzer bekommt die Frage, Bestandsnutzer nur den Hinweis, danach nichts mehr', () => {
    expect(tourStartDecision({ onboardingDone: false, sessionCount: 0 })).toBe('offer');
    expect(tourStartDecision({ onboardingDone: false, sessionCount: 3 })).toBe('hint');
    expect(tourStartDecision({ onboardingDone: true, sessionCount: 0 })).toBe('none');
    expect(tourStartDecision({ onboardingDone: true, sessionCount: 3 })).toBe('none');
  });

  it('wartet bei Dialog, Rückfrage und wegklickbarer Ankündigung', () => {
    const free = { dialog: false, pending: 0, announcements: [] };
    expect(isTourBlocked(free)).toBe(false);
    expect(isTourBlocked({ ...free, dialog: true })).toBe(true);
    expect(isTourBlocked({ ...free, pending: 1 })).toBe(true);
    expect(isTourBlocked({ ...free, announcements: [{ level: 'info' }] })).toBe(true);
  });

  it('eine dauerhafte Ankündigung verhindert den Rundgang nicht für immer', () => {
    expect(isTourBlocked({ dialog: false, pending: 0, announcements: [{ level: 'wichtig' }, { level: 'info', dismissible: false }] })).toBe(false);
  });

  it('die Einstellungen kennen das Feld', () => {
    expect(DEFAULT_SETTINGS.onboardingDone).toBe(false);
    expect(sanitizeSettings({ onboardingDone: true }).onboardingDone).toBe(true);
    expect(sanitizeSettings({ onboardingDone: 'ja' as unknown as boolean }).onboardingDone).toBe(false);
  });
});

describe('Antwort auf die erste Karte', () => {
  it('„Später“ speichert nichts und startet nichts', async () => {
    const { host, log } = fakeHost();
    await answerOffer('later', host);
    expect(log).toEqual([]);
  });

  it('„Nicht mehr zeigen“ merkt sich das, ohne zu starten', async () => {
    const { host, log } = fakeHost();
    await answerOffer('never', host);
    expect(log).toEqual(['settings:{"onboardingDone":true}']);
  });

  it('„Rundgang starten“ merkt sich das und startet am Beispielordner', async () => {
    const { host, log } = fakeHost();
    await answerOffer('start', host);
    expect(log).toEqual(['settings:{"onboardingDone":true}', 'demo', 'go:work', 'set:{"tour":{"step":0}}']);
  });
});

describe('Start aus Palette und Hilfe', () => {
  it('wechselt in die Arbeitsansicht, auch aus der Startansicht', async () => {
    const { host, log } = fakeHost();
    await runTour(host);
    expect(log).toEqual(['demo', 'go:work', 'set:{"tour":{"step":0}}']);
  });

  it.each([
    ['Ordner schon eingebunden', { folders: 1 }],
    ['Gespräch schon begonnen', { messages: 2 }],
    ['Aufgabe läuft', { running: true }],
  ])('bindet keinen Beispielordner ein: %s', async (_name, over) => {
    const { host, log } = fakeHost(over);
    await runTour(host);
    expect(log).toEqual(['go:work', 'set:{"tour":{"step":0}}']);
  });

  it('beginnt wieder vorn, wenn schon ein Rundgang läuft', async () => {
    const { host, log } = fakeHost({ tour: { step: 4 }, folders: 1 });
    await runTour(host);
    expect(log).toContain('set:{"tour":{"step":0}}');
  });

  it('zweimal schnell hintereinander bindet nur einmal ein', async () => {
    let calls = 0;
    let release = () => {};
    const gate = new Promise<void>((r) => (release = r));
    const { host } = fakeHost({
      demo: async () => {
        calls++;
        await gate;
      },
    });
    const first = runTour(host);
    const second = runTour(host);
    release();
    await Promise.all([first, second]);
    expect(calls).toBe(1);
  });
});

describe('Schritte', () => {
  it('sechs Schritte in fester Reihenfolge', () => {
    expect(TOUR_STEPS.map((s) => s.mark)).toEqual(['dateien', 'eingabe', 'modus', 'seitenbereich', 'palette', 'hilfe']);
    for (const s of TOUR_STEPS) {
      expect(s.title).toBeTruthy();
      expect(s.text).toBeTruthy();
    }
  });

  it('jede Marke gibt es in der Oberfläche', () => {
    const src = ['Sidebar', 'ProjectMenu', 'Composer', 'StatusBar', 'SidePanel'].map((f) => readFileSync(new URL(`../src/ui/${f}.tsx`, import.meta.url), 'utf8')).join('\n');
    for (const { mark } of TOUR_STEPS) expect(src).toMatch(new RegExp(`(data-)?tour="${mark}"`));
  });

  it('Zurück, Weiter und Ende', () => {
    expect(stepAfter(0, 1)).toBe(1);
    expect(stepAfter(1, -1)).toBe(0);
    expect(stepAfter(0, -1)).toBe(0);
    expect(stepAfter(TOUR_STEPS.length - 1, 1)).toBeNull();
    expect(stepCounter(1)).toBe('2 von 6');
  });
});

describe('Lage der Karte', () => {
  const viewport = { width: 1280, height: 800 };
  const card = { width: 340, height: 200 };
  const rect = (left: number, top: number, width: number, height: number) => ({ left, top, width, height });

  it('ohne Marke, ausgeblendet oder außerhalb des Fensters: mittig (null)', () => {
    expect(placeCard(null, card, viewport)).toBeNull();
    expect(placeCard(rect(0, 0, 0, 0), card, viewport)).toBeNull();
    expect(placeCard(rect(-400, 100, 300, 100), card, viewport)).toBeNull();
    expect(placeCard(rect(100, 900, 300, 100), card, viewport)).toBeNull();
  });

  it('steht rechts neben der Seitenleiste', () => {
    expect(placeCard(rect(0, 100, 270, 300), card, viewport)).toEqual({ left: 282, top: 100 });
  });

  it('steht links neben dem Seitenbereich', () => {
    expect(placeCard(rect(900, 0, 380, 800), card, viewport)).toEqual({ left: 548, top: 8 });
  });

  it('steht über der Eingabe, wenn seitlich kein Platz ist', () => {
    expect(placeCard(rect(260, 640, 760, 140), card, viewport)).toEqual({ left: 260, top: 428 });
  });

  it('bleibt im Fenster', () => {
    const p = placeCard(rect(10, 780, 40, 18), card, viewport)!;
    expect(p.top + card.height).toBeLessThanOrEqual(viewport.height - 8);
    expect(p.left).toBeGreaterThanOrEqual(8);
  });

  it('mittig, wenn nirgends Platz ist', () => {
    expect(placeCard(rect(0, 0, 375, 700), card, { width: 375, height: 700 })).toBeNull();
  });
});

describe('Esc', () => {
  const event = (key: string) => ({ key, preventDefault: vi.fn(), stopPropagation: vi.fn() });

  it('beendet und hält das Ereignis an, damit die App keine Aufgabe abbricht', () => {
    const end = vi.fn();
    const e = event('Escape');
    handleTourKey(e, end);
    expect(end).toHaveBeenCalledOnce();
    expect(e.preventDefault).toHaveBeenCalled();
    expect(e.stopPropagation).toHaveBeenCalled();
  });

  it('lässt andere Tasten durch', () => {
    const end = vi.fn();
    const e = event('Enter');
    handleTourKey(e, end);
    expect(end).not.toHaveBeenCalled();
    expect(e.stopPropagation).not.toHaveBeenCalled();
  });

  it('der Rundgang hört in der Einfangphase zu', () => {
    const src = readFileSync(new URL('../src/ui/features/Tour.tsx', import.meta.url), 'utf8');
    expect(src).toMatch(/addEventListener\('keydown', \w+, true\)/);
    expect(src).toMatch(/removeEventListener\('keydown', \w+, true\)/);
  });
});

describe('Schmale Fenster (Seitenleiste ausgeblendet)', () => {
  const byMark = (mark: string) => TOUR_STEPS.find((s) => s.mark === mark)!;

  it.each(['dateien', 'palette', 'hilfe'])('„%s“ verweist nicht auf die ausgeblendete Seitenleiste', (mark) => {
    const narrow = stepText(byMark(mark), true, 'Strg+K');
    expect(narrow).not.toMatch(/Links|diesem Knopf|^Hier/);
    expect(narrow).not.toBe(stepText(byMark(mark), false, 'Strg+K'));
  });

  it('nennt dort Wege über die Eingabe und das Kürzel', () => {
    expect(stepText(byMark('dateien'), true, 'Strg+K')).toContain('@');
    expect(stepText(byMark('palette'), true, 'Strg+K')).toContain('Strg+K');
    expect(stepText(byMark('hilfe'), true, 'Strg+K')).toContain('/hilfe');
  });

  it('lässt die übrigen Schritte gleich', () => {
    expect(stepText(byMark('eingabe'), true, 'Strg+K')).toBe(byMark('eingabe').text);
  });
});

describe('Esc bricht die Aufgabe ab', () => {
  const key = { key: 'Escape', repeat: false, defaultPrevented: false };

  it('nur beim ersten Anschlag, nicht bei Wiederholung durch Gedrückthalten', () => {
    expect(isAbortKey(key)).toBe(true);
    expect(isAbortKey({ ...key, repeat: true })).toBe(false);
  });

  it('nicht bei schon behandelten oder anderen Tasten', () => {
    expect(isAbortKey({ ...key, defaultPrevented: true })).toBe(false);
    expect(isAbortKey({ ...key, key: 'Enter' })).toBe(false);
  });
});
