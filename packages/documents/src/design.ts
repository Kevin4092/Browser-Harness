/** Gestaltungen für Präsentationen, Word- und Excel-Dateien: aufeinander abgestimmte Farben mit genug Kontrast. */
import { DESIGN_CATALOG, DESIGN_NAMES, DESIGN_PALETTES, type DesignCatalogEntry, type DesignChoice, type DesignName, type DesignPalette } from '@bh/agent-core';
import { lighten, parseHex, toHex } from './view-color.js';

export { DESIGN_CATALOG, DESIGN_NAMES, type DesignCatalogEntry };

export interface Design extends DesignPalette {
  name: DesignName;
  font: string;
}

const DESIGNS = DESIGN_PALETTES;

/** Relative Helligkeit nach WCAG, 0 bis 1 */
export function luminance(hex: string): number {
  const [r, g, b] = parseHex(hex.replace('#', '')).map((v) => {
    const x = v / 255;
    return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
/** Kontrast zweier Farben, 1 bis 21; ab 4,5 gut lesbar, große Schrift ab 3 */
export function contrast(a: string, b: string): number {
  const [x, y] = [luminance(a), luminance(b)].sort((p, q) => q - p) as [number, number];
  return (x + 0.05) / (y + 0.05);
}
/** Weiß oder Dunkel, was auf dieser Fläche besser lesbar ist */
export const inkOn = (fill: string): string => (contrast(fill, 'FFFFFF') >= 3 ? 'FFFFFF' : '14181F');

const bare = (c: Parameters<typeof toHex>[0]) => toHex(c).slice(1).toUpperCase();
/** #RGB, #RRGGBB oder RRGGBB; undefined, wenn es keine Farbe ist */
export function cleanHex(c: string | undefined): string | undefined {
  const s = c?.trim().replace(/^#/, '') ?? '';
  if (/^[0-9a-f]{3}$/i.test(s)) return [...s].map((x) => x + x).join('').toUpperCase();
  return /^[0-9a-f]{6}$/i.test(s) ? s.toUpperCase() : undefined;
}

export function makeDesign(choice: DesignChoice = {}): Design {
  const name = choice.name && DESIGNS[choice.name] ? choice.name : 'klar';
  const base = DESIGNS[name];
  const font = choice.font?.replace(/[<>&"]/g, '').trim() || 'Montserrat';
  let accent = cleanHex(choice.accent);
  if (!accent) return { ...base, name, font };
  // Hausfarbe so weit abdunkeln bzw. aufhellen, dass sie sich vom Hintergrund abhebt
  for (let i = 0; i < 12 && contrast(accent, base.background) < 3; i++) accent = bare(lighten(parseHex(accent), base.dark ? 1 : 0.9, base.dark ? 0.06 : 0));
  let cover = base.cover;
  if (!base.dark) {
    cover = accent;
    for (let i = 0; i < 14 && contrast(cover, 'FFFFFF') < 8; i++) cover = bare(lighten(parseHex(cover), 0.88, 0));
  }
  return { ...base, name, font, cover, accents: [accent, ...base.accents.slice(1)] as Design['accents'] };
}
