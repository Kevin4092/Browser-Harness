import { describe, expect, it } from 'vitest';
import type { FolderKind } from '../src/agent/protocol';
import { currentProject, foldersToClose, groupByDay, inProject, projectLabel } from '../src/state/features/projects';
import { modelId, parseNumber } from '../src/state/features/services';
import { menuPosition } from '../src/ui/ActionMenu';

const f = (id: string, name = id, kind: FolderKind = 'native') => ({ id, name, kind });

describe('Projekte', () => {
  it('eingebundene Ordner gehen vor denen der Sitzung', () => {
    expect(currentProject([f('a')], [f('b')])).toEqual([f('a')]);
    expect(currentProject([], [f('b')])).toEqual([f('b')]);
  });

  it('Bezeichnung', () => {
    expect(projectLabel([])).toBe('Kein Projekt');
    expect(projectLabel([f('a', 'Kunden')])).toBe('Kunden');
    expect(projectLabel([f('a', 'Kunden'), f('b'), f('c')])).toBe('Kunden + 2');
  });

  it('gleicher Name genügt nur bei hochgeladenen Ordnern', () => {
    expect(inProject({ folders: [f('a', 'Rechnungen')] }, [f('b', 'Rechnungen')])).toBe(false);
    expect(inProject({ folders: [f('a', 'Rechnungen', 'upload')] }, [f('b', 'Rechnungen', 'upload')])).toBe(true);
    expect(inProject({ folders: [] }, [f('b')])).toBe(false);
  });

  it('beim Sitzungswechsel gehen fremde Ordner zu, hochgeladene und bei Sitzungen ohne Ordner alle bleiben', () => {
    const mounted = [f('a'), f('b'), f('u', 'u', 'upload')];
    expect(foldersToClose(mounted, [f('b')]).map((x) => x.id)).toEqual(['a']);
    expect(foldersToClose(mounted, [])).toEqual([]);
  });

  it('gliedert nach Kalendertagen und behält die Reihenfolge', () => {
    const now = new Date(2026, 11, 24, 0, 30).getTime();
    const at = (...d: [number, number, number, number]) => ({ updated: new Date(...d).getTime() });
    const list = [at(2026, 11, 24, 0), at(2026, 11, 23, 23), at(2026, 11, 23, 8), at(2026, 11, 18, 8), at(2026, 11, 1, 8), at(2025, 5, 1, 8)];
    expect(groupByDay(list, now).map((g) => [g.label, g.items.length])).toEqual([['Heute', 1], ['Gestern', 2], ['Letzte 7 Tage', 1], ['Letzte 30 Tage', 1], ['Älter', 1]]);
    expect(groupByDay(list, now).flatMap((g) => g.items)).toEqual(list);
  });
});

describe('Lage des Aktionsmenüs', () => {
  const win = { width: 1000, height: 600 };
  const at = (left: number, top: number) => ({ left, right: left + 26, top, bottom: top + 26 });
  it('darunter, wenn Platz ist, sonst darüber', () => {
    expect(menuPosition(at(200, 100), { width: 220, height: 300 }, win)).toMatchObject({ left: 200, top: 130 });
    expect(menuPosition(at(200, 500), { width: 220, height: 300 }, win)).toMatchObject({ left: 200, top: 196 });
  });
  it('bleibt im Fenster, auch wenn es zu hoch oder zu breit ist', () => {
    expect(menuPosition(at(950, 100), { width: 220, height: 100 }, win).left).toBe(756);
    expect(menuPosition(at(0, 300), { width: 990, height: 2000 }, win)).toMatchObject({ left: 8, top: 8, maxHeight: 288 });
  });
});

describe('Eingaben der Verwaltung', () => {
  it('Kennung aus dem Modellnamen, eindeutig', () => {
    expect(modelId('Qwen/Qwen3-30B A3B', [])).toBe('qwen3-30b-a3b');
    expect(modelId('klein', ['klein', 'klein-2'])).toBe('klein-3');
    expect(modelId('???', [])).toBe('modell');
  });
  it('Zahlen in deutscher Schreibweise', () => {
    expect(['0,6', '131.072', '32768', '0.6', ' 8 192 '].map(parseNumber)).toEqual([0.6, 131072, 32768, 0.6, 8192]);
    expect(parseNumber('')).toBeNaN();
    expect(parseNumber('viel')).toBeNaN();
  });
});
