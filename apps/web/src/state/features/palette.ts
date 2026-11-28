/**
 * Befehlspalette: Quellen sammeln, Rangfolge, Gruppierung (rein funktional).
 * Rumpf aus AP0 – die Umsetzung folgt in AP7.
 */
export interface PaletteEntry {
  id: string;
  group: string;
  label: string;
}

export function rankPalette(_query: string): PaletteEntry[] {
  return [];
}
