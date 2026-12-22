import { describe, expect, it } from 'vitest';
import { clampWidth, keyWidth, PANEL_MIN, panelMax, readWidth, writeWidth } from '../src/state/features/side-width';

const memory = () => {
  const m = new Map<string, string>();
  return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), removeItem: (k: string) => void m.delete(k) };
};

describe('Breite des Seitenbereichs', () => {
  it('lässt dem Gespräch 420 px und dem Bereich 300 px', () => {
    expect(clampWidth(100, 1740)).toBe(PANEL_MIN);
    expect(clampWidth(800, 1740)).toBe(800);
    expect(clampWidth(5000, 1740)).toBe(1320);
    // zu wenig Platz für beide: der Bereich behält sein Minimum
    expect(panelMax(700)).toBe(PANEL_MIN);
    expect(clampWidth(900, 700)).toBe(PANEL_MIN);
  });

  it('folgt den Tasten am linken Griff', () => {
    expect(keyWidth('ArrowLeft', 500, 1740)).toBe(516);
    expect(keyWidth('ArrowRight', 500, 1740, true)).toBe(436);
    expect(keyWidth('Home', 500, 1740)).toBe(PANEL_MIN);
    expect(keyWidth('End', 500, 1740)).toBe(1320);
    expect(keyWidth('a', 500, 1740)).toBeNull();
  });

  it('merkt die Wahl je Nutzer und vergisst sie beim Zurücksetzen', () => {
    const s = memory();
    expect(readWidth('anna', s)).toBeNull();
    writeWidth('anna', 640, s);
    expect(readWidth('anna', s)).toBe(640);
    expect(readWidth('ben', s)).toBeNull();
    writeWidth('anna', null, s);
    expect(readWidth('anna', s)).toBeNull();
  });

  it('übergeht Unbrauchbares und gesperrten Speicher', () => {
    const s = memory();
    s.setItem('bh.seitenbreite:anna', 'breit');
    expect(readWidth('anna', s)).toBeNull();
    const locked = () => {
      throw new Error('gesperrt');
    };
    const blocked = { getItem: locked, setItem: locked, removeItem: locked };
    expect(readWidth('anna', blocked)).toBeNull();
    expect(() => writeWidth('anna', 400, blocked)).not.toThrow();
  });
});
