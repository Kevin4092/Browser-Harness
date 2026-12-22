/** Gestaltungen für Präsentationen, Word- und Excel-Dateien: aufeinander abgestimmte Farben mit genug Kontrast. */
import type { DesignChoice, DesignName } from '@bh/agent-core';
import { lighten, parseHex, toHex } from './view-color.js';

export interface Design {
  name: DesignName;
  dark: boolean;
  /** Farben als RRGGBB */
  background: string;
  text: string;
  /** Nebensächliches: Untertitel, Quellen */
  muted: string;
  /** Flächen hinter Karten und Tabellen */
  surface: string;
  /** Titelfolie und Abschnitte */
  cover: string;
  accents: [string, string, string, string, string, string];
  font: string;
}

type Base = Omit<Design, 'name' | 'font'>;
const DESIGNS: Record<DesignName, Base> = {
  nacht: { dark: true, background: '0B1324', text: 'F4F7FB', muted: 'A9B6CA', surface: '19253D', cover: '0B1324', accents: ['38BDF8', 'A78BFA', '34D399', 'FBBF24', 'FB7185', '60A5FA'] },
  klar: { dark: false, background: 'FFFFFF', text: '0F172A', muted: '51607A', surface: 'EFF3FA', cover: '0F2A5F', accents: ['2563EB', '0E9AA7', '7C3AED', 'F59E0B', 'E5484D', '16A34A'] },
  wald: { dark: false, background: 'FBFAF5', text: '1D2B24', muted: '56655C', surface: 'ECF0E4', cover: '1B4636', accents: ['2F6B4F', 'D9A441', 'C8663F', '3D7C8C', '7FA650', '8A6F4D'] },
  koralle: { dark: false, background: 'FFFBF7', text: '2B1B2E', muted: '6B5870', surface: 'FBECE2', cover: '43204A', accents: ['DB4C26', 'F3A712', '15897F', '5B2A57', '3B5BA5', 'D1495B'] },
  graphit: { dark: true, background: '1B1E23', text: 'F5F5F2', muted: 'B4B8BF', surface: '2B2F37', cover: '1B1E23', accents: ['F5B82E', '4FD1C5', 'FF7A59', '9AA5FF', '7ED957', 'F472B6'] },
  sachlich: { dark: false, background: 'FFFFFF', text: '1F2933', muted: '566270', surface: 'F1F4F7', cover: '1F3A5F', accents: ['1F4E79', 'B08D57', '4F7F8C', 'A44A3F', '6B8E7F', '7A6C9C'] },
};
export const DESIGN_NAMES = Object.keys(DESIGNS) as DesignName[];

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
