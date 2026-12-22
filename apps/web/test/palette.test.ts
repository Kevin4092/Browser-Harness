import { describe, expect, it, vi } from 'vitest';
import type { SessionMeta } from '../src/agent/protocol';
import { applyComposerInsert } from '../src/ui/Composer';
import { matchScore, type PaletteHost, type PaletteSection, type PaletteSources, rankPalette, runPaletteEntry } from '../src/state/features/palette';

function session(id: string, title: string, updated: number, extra: Partial<SessionMeta> = {}): SessionMeta {
  return { id, title, created: updated, updated, folders: [], messageCount: 2, ...extra };
}

function sources(patch: Partial<PaletteSources> = {}): PaletteSources {
  return { sessions: [], contentHits: [], assistants: [], commands: [], skills: [], files: [], hasFolder: false, ...patch };
}

const group = (sections: PaletteSection[], id: PaletteSection['group']) => sections.find((s) => s.group === id)?.entries ?? [];
const labels = (sections: PaletteSection[], id: PaletteSection['group']) => group(sections, id).map((e) => e.label);

describe('Befehlspalette: Rangfolge', () => {
  it('Anfang vor Wortanfang vor Teiltreffer vor Stichwort', () => {
    expect(matchScore('plan', 'Planung')).toBeGreaterThan(matchScore('plan', 'Der Plan'));
    expect(matchScore('plan', 'Der Plan')).toBeGreaterThan(matchScore('plan', 'Bauplan'));
    expect(matchScore('plan', 'Bauplan')).toBeGreaterThan(matchScore('plan', 'Anderes', ['ein Plan']));
    expect(matchScore('plan', 'Anderes', ['nichts'])).toBe(0);
  });

  it('erkennt Wortanfänge auch nach Trennzeichen und bei mehreren Wörtern', () => {
    expect(matchScore('2026', 'bericht_2026.pdf')).toBe(matchScore('bericht', 'Quartals-Bericht'));
    expect(matchScore('neue sit', 'Neue Sitzung')).toBeGreaterThan(0);
  });

  it('sortiert innerhalb der Gruppe, bei Gleichstand nach Aktualität', () => {
    const r = rankPalette('plan', sources({ sessions: [session('a', 'Bauplan', 30), session('b', 'Planung alt', 10), session('c', 'Planung neu', 20)] }));
    expect(labels(r, 'sessions')).toEqual(['Planung neu', 'Planung alt', 'Bauplan']);
  });

  it('stellt die Gruppe mit dem besten Treffer nach vorn', () => {
    const r = rankPalette('bericht', sources({ sessions: [session('a', 'Jahresbericht', 1)], files: ['x/bericht.md'], hasFolder: true }));
    expect(r.map((s) => s.group)).toEqual(['files', 'sessions']);
  });
});

describe('Befehlspalette: Gruppen und Grenzen', () => {
  it('ohne Eingabe: letzte Sitzungen und Aktionen, ohne Archiv', () => {
    const sessions = Array.from({ length: 8 }, (_, i) => session(`s${i}`, `Sitzung ${i}`, i));
    sessions.push(session('x', 'Archiviert', 100, { archived: true }));
    const r = rankPalette('  ', sources({ sessions, files: ['a.txt'], hasFolder: true }));
    expect(r.map((s) => [s.group, s.title])).toEqual([
      ['sessions', 'Letzte Sitzungen'],
      ['actions', 'Aktionen'],
    ]);
    expect(labels(r, 'sessions')).toEqual(['Sitzung 7', 'Sitzung 6', 'Sitzung 5', 'Sitzung 4', 'Sitzung 3']);
    expect(labels(r, 'actions')).toEqual(['Neue Sitzung', 'Temporärer Chat', 'Ordner wählen', 'Wissen', 'Einstellungen']);
  });

  it('ohne Sitzungen bleibt nur die Gruppe Aktionen', () => {
    expect(rankPalette('', sources()).map((s) => s.group)).toEqual(['actions']);
  });

  it('findet alle Aktionen', () => {
    for (const name of ['Neue Sitzung', 'Temporärer Chat', 'Ordner wählen', 'Wissen', 'Einstellungen', 'Hilfe', 'Hell/Dunkel', 'Rundgang', 'Sitzung importieren']) {
      expect(labels(rankPalette(name, sources()), 'actions')).toContain(name);
    }
  });

  it('zeigt je Gruppe höchstens 5 Treffer', () => {
    const many = Array.from({ length: 9 }, (_, i) => i);
    const r = rankPalette(
      'test',
      sources({
        sessions: many.map((i) => session(`s${i}`, `Test ${i}`, i)),
        assistants: many.map((i) => ({ id: `a${i}`, name: `Test ${i}`, description: '', systemPrompt: '', source: 'company' as const })),
        commands: many.map((i) => ({ name: `test${i}`, description: '', source: 'workspace' as const })),
        files: many.map((i) => `test${i}.txt`),
        hasFolder: true,
      }),
    );
    for (const s of r) expect(s.entries).toHaveLength(5);
    expect(r.map((s) => s.group).sort()).toEqual(['assistants', 'commands', 'files', 'sessions']);
  });

  it('nichts gefunden: keine Gruppen', () => {
    expect(rankPalette('xyzxyz', sources())).toEqual([]);
  });

  it('ohne Ordner keine Dateigruppe', () => {
    expect(group(rankPalette('angebot', sources({ files: ['angebot.txt'] })), 'files')).toEqual([]);
  });

  it('Dateien: Name vor Pfad, mit Elternordner als Hinweis', () => {
    const r = rankPalette('angebot', sources({ files: ['angebot/liste.txt', 'a/Angebot.pdf'], hasFolder: true }));
    expect(group(r, 'files').map((e) => [e.label, e.hint, e.target])).toEqual([
      ['Angebot.pdf', 'a', { kind: 'file', path: 'a/Angebot.pdf' }],
      ['liste.txt', 'angebot', { kind: 'file', path: 'angebot/liste.txt' }],
    ]);
  });

  it('Inhaltssuche erst ab 3 Zeichen, nach Titeltreffern, ohne Doppelte', () => {
    const src = sources({
      sessions: [session('a', 'Miete', 1), session('b', 'Vertrag', 2, { archived: true })],
      contentHits: [
        { id: 'a', title: 'Miete', updated: 1, snippet: 'Miete' },
        { id: 'b', title: 'Vertrag', updated: 2, snippet: '… die Miete steigt', archived: true },
      ],
    });
    expect(labels(rankPalette('mi', src), 'sessions')).toEqual(['Miete']);
    const hits = group(rankPalette('mie', src), 'sessions');
    expect(hits.map((e) => e.label)).toEqual(['Miete', 'Vertrag']);
    expect(hits[1]!.hint).toBe('Archiv · … die Miete steigt');
  });

  it('Assistenten werden auch über die Beschreibung gefunden', () => {
    const r = rankPalette('vertrag', sources({ assistants: [{ id: 'jura', name: 'Rechtshelfer', description: 'Prüft Verträge und Vertragsentwürfe', systemPrompt: '', source: 'company' }] }));
    expect(group(r, 'assistants').map((e) => e.target)).toEqual([{ kind: 'assistant', id: 'jura' }]);
  });
});

describe('Befehlspalette: Befehle', () => {
  const src = sources({
    commands: [
      { name: 'bericht', description: 'Wochenbericht', source: 'workspace' },
      { name: 'brief', description: 'Brief schreiben', argumentHint: '<Empfänger>', source: 'personal' },
      { name: 'neu', description: 'wird vom eingebauten Befehl verdeckt', source: 'personal' },
    ],
    skills: [{ name: 'bilanz', description: 'Bilanz lesen', source: 'company' }],
  });
  const target = (query: string, label: string) => group(rankPalette(query, src), 'commands').find((e) => e.label === label)?.target;

  it('merkt sich, ob ein Befehl Argumente hat', () => {
    expect(target('kosten', '/kosten')).toEqual({ kind: 'command', name: 'kosten', takesArgs: false });
    expect(target('modus', '/modus')).toEqual({ kind: 'command', name: 'modus', takesArgs: true });
    expect(target('bericht', '/bericht')).toEqual({ kind: 'command', name: 'bericht', takesArgs: false });
    expect(target('brief', '/brief')).toEqual({ kind: 'command', name: 'brief', takesArgs: true });
    expect(target('bilanz', '/bilanz')).toEqual({ kind: 'command', name: 'bilanz', takesArgs: true });
  });

  it('versteht den Schrägstrich und Aliasnamen', () => {
    expect(labels(rankPalette('/kos', src), 'commands')[0]).toBe('/kosten');
    expect(labels(rankPalette('verbrauch', src), 'commands')).toContain('/kosten');
    expect(labels(rankPalette('/', src), 'commands')).toHaveLength(5);
  });

  it('zeigt gleichnamige Befehle nur einmal (eingebaut zuerst)', () => {
    const found = group(rankPalette('/neu', src), 'commands').filter((e) => e.label === '/neu');
    expect(found).toHaveLength(1);
    expect(found[0]!.hint).toBe('Neue Sitzung beginnen');
  });
});

function host(state: Partial<PaletteHost['app']['state']> = {}) {
  const app = {
    state: { view: 'work', folders: [] as unknown[], live: { running: false }, ...state },
    go: vi.fn(),
    toast: vi.fn(),
    newSession: vi.fn(async () => {}),
    pickFolder: vi.fn(async () => {}),
    updateSettings: vi.fn(async () => {}),
    loadSession: vi.fn(async () => {}),
    startWithAssistant: vi.fn(async () => {}),
    submit: vi.fn(async () => {}),
    insertCommandIntoComposer: vi.fn(),
    insertIntoComposerMention: vi.fn(),
    openPreview: vi.fn(),
  };
  return { app, startTour: vi.fn(), importSessionFile: vi.fn(async () => {}), isDark: () => false };
}

describe('Befehlspalette: Ausführen', () => {
  it('Befehl ohne Argument wird ausgeführt, in der Arbeitsansicht', async () => {
    const h = host({ view: 'start' });
    await runPaletteEntry({ kind: 'command', name: 'kosten', takesArgs: false }, h);
    expect(h.app.go).toHaveBeenCalledWith('work');
    expect(h.app.submit).toHaveBeenCalledWith('/kosten');
    expect(h.app.insertCommandIntoComposer).not.toHaveBeenCalled();
  });

  it('/ordner öffnet die Ordnerwahl, ohne die Ansicht vorher zu wechseln', async () => {
    const h = host({ view: 'start' });
    await runPaletteEntry({ kind: 'command', name: 'ordner', takesArgs: false }, h);
    expect(h.app.go).not.toHaveBeenCalled();
    expect(h.app.submit).toHaveBeenCalledWith('/ordner');
  });

  it('Befehl mit Argument landet im Eingabefeld', async () => {
    const h = host({ view: 'knowledge' });
    await runPaletteEntry({ kind: 'command', name: 'modus', takesArgs: true }, h);
    expect(h.app.go).toHaveBeenCalledWith('work');
    expect(h.app.insertCommandIntoComposer).toHaveBeenCalledWith('modus');
    expect(h.app.submit).not.toHaveBeenCalled();
  });

  it('Datei: Vorschau, mit Umschalt als Erwähnung', async () => {
    const h = host({ view: 'settings' });
    await runPaletteEntry({ kind: 'file', path: 'a/b.txt' }, h);
    expect(h.app.go).toHaveBeenCalledWith('work');
    expect(h.app.openPreview).toHaveBeenCalledWith('a/b.txt');
    const m = host();
    await runPaletteEntry({ kind: 'file', path: 'a/b.txt' }, m, true);
    expect(m.app.insertIntoComposerMention).toHaveBeenCalledWith('a/b.txt');
    expect(m.app.openPreview).not.toHaveBeenCalled();
  });

  it('Sitzung öffnen und Assistent starten', async () => {
    const h = host();
    await runPaletteEntry({ kind: 'session', id: 's1' }, h);
    await runPaletteEntry({ kind: 'assistant', id: 'a1' }, h);
    expect(h.app.loadSession).toHaveBeenCalledWith('s1');
    expect(h.app.startWithAssistant).toHaveBeenCalledWith('a1');
  });

  it('Neue Sitzung und Temporärer Chat', async () => {
    const h = host({ view: 'help' });
    await runPaletteEntry({ kind: 'action', action: 'new' }, h);
    expect(h.app.newSession).toHaveBeenLastCalledWith();
    expect(h.app.go).toHaveBeenLastCalledWith('start');
    await runPaletteEntry({ kind: 'action', action: 'temporary' }, h);
    expect(h.app.newSession).toHaveBeenLastCalledWith({ temporary: true });
    expect(h.app.go).toHaveBeenLastCalledWith('work');
  });

  it('während der Arbeit bleibt die Ansicht stehen; newSession zeigt den Hinweis', async () => {
    const h = host({ view: 'help', live: { running: true } });
    await runPaletteEntry({ kind: 'action', action: 'new' }, h);
    await runPaletteEntry({ kind: 'action', action: 'temporary' }, h);
    expect(h.app.newSession).toHaveBeenCalledTimes(2);
    expect(h.app.go).not.toHaveBeenCalled();
  });

  it('Ansichten, Ordnerwahl und Hell/Dunkel', async () => {
    const h = host();
    for (const action of ['knowledge', 'schedules', 'settings', 'help', 'folder', 'theme'] as const) await runPaletteEntry({ kind: 'action', action }, h);
    expect(h.app.go.mock.calls).toEqual([['knowledge'], ['schedules'], ['settings'], ['help']]);
    expect(h.app.pickFolder).toHaveBeenCalled();
    expect(h.app.updateSettings).toHaveBeenCalledWith({ theme: 'dark' });
    const dark = { ...host(), isDark: () => true };
    await runPaletteEntry({ kind: 'action', action: 'theme' }, dark);
    expect(dark.app.updateSettings).toHaveBeenCalledWith({ theme: 'light' });
  });

  it('fängt Fehler von Rundgang und Import als Hinweis ab', async () => {
    const h = host();
    h.startTour.mockImplementation(() => {
      throw new Error('Der Rundgang ist noch nicht verfügbar.');
    });
    h.importSessionFile.mockRejectedValue(new Error('Sitzung importieren ist noch nicht verfügbar.'));
    await runPaletteEntry({ kind: 'action', action: 'tour' }, h);
    await runPaletteEntry({ kind: 'action', action: 'import' }, h);
    expect(h.app.toast.mock.calls).toEqual([
      ['Der Rundgang ist noch nicht verfügbar.', 'error'],
      ['Sitzung importieren ist noch nicht verfügbar.', 'error'],
    ]);
  });
});

describe('Befehl in das Eingabefeld übernehmen', () => {
  const command = (draft: string) => applyComposerInsert(draft, { text: 'neu', command: true });

  it('leere Eingabe ergibt nur den Befehl', () => {
    expect(command('')).toBe('/neu ');
    expect(command('  \n')).toBe('/neu ');
  });

  it('der Entwurf bleibt als Argument erhalten', () => {
    expect(command('bitte kurz fassen')).toBe('/neu bitte kurz fassen');
    expect(command('  Zeile eins\nZeile zwei')).toBe('/neu Zeile eins\nZeile zwei');
  });

  it('ein vorhandener Befehl wird ersetzt, das Argument bleibt', () => {
    expect(command('/alt bitte kurz')).toBe('/neu bitte kurz');
    expect(command('  /alt:unter.punkt\nText')).toBe('/neu\nText');
    expect(command('/alt')).toBe('/neu ');
    expect(command('/')).toBe('/neu ');
  });

  it('ein Pfad am Anfang ist kein Befehl', () => {
    expect(command('/home/anna/plan.md prüfen')).toBe('/neu /home/anna/plan.md prüfen');
  });

  it('ohne Befehl: ersetzen oder anhängen wie bisher', () => {
    expect(applyComposerInsert('alt', { text: 'Beispiel' })).toBe('Beispiel');
    expect(applyComposerInsert('Lies', { text: '@a.md ', append: true })).toBe('Lies @a.md ');
    expect(applyComposerInsert('Lies ', { text: '@a.md ', append: true })).toBe('Lies @a.md ');
    expect(applyComposerInsert('', { text: '@a.md ', append: true })).toBe('@a.md ');
  });
});
