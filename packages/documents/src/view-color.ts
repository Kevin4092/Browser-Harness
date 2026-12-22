/** Farben aus Office-Dateien (Design, Aufhellung, Palette) nach CSS. */
import { childEls, type El } from './edit-office.js';

type Rgb = [number, number, number];

export const parseHex = (h: string): Rgb => {
  const s = h.length === 8 ? h.slice(2) : h;
  return [0, 2, 4].map((i) => parseInt(s.slice(i, i + 2), 16) || 0) as Rgb;
};
export const toHex = (c: Rgb): string => `#${c.map((x) => Math.round(Math.min(255, Math.max(0, x))).toString(16).padStart(2, '0')).join('')}`;

function toHsl([r, g, b]: Rgb): Rgb {
  const [x, y, z] = [r / 255, g / 255, b / 255];
  const max = Math.max(x, y, z);
  const min = Math.min(x, y, z);
  const l = (max + min) / 2;
  const d = max - min;
  if (!d) return [0, 0, l];
  const s = d / (1 - Math.abs(2 * l - 1));
  const h = max === x ? ((y - z) / d + 6) % 6 : max === y ? (z - x) / d + 2 : (x - y) / d + 4;
  return [h * 60, s, l];
}
function fromHsl([h, s, l]: Rgb): Rgb {
  const c = (1 - Math.abs(2 * l - 1)) * s;
  const x = c * (1 - Math.abs(((h / 60) % 2) - 1));
  const m = l - c / 2;
  const [r, g, b] = h < 60 ? [c, x, 0] : h < 120 ? [x, c, 0] : h < 180 ? [0, c, x] : h < 240 ? [0, x, c] : h < 300 ? [x, 0, c] : [c, 0, x];
  return [(r + m) * 255, (g + m) * 255, (b + m) * 255];
}
/** Helligkeit ändern: L' = L * mul + add */
export function lighten(c: Rgb, mul: number, add: number): Rgb {
  const [h, s, l] = toHsl(c);
  return fromHsl([h, s, Math.min(1, Math.max(0, l * mul + add))]);
}

/** Farben des Designs: dk1, lt1, accent1 … als Hex ohne # */
export function themeColors(theme: El | undefined): Map<string, string> {
  const out = new Map<string, string>();
  const scheme = theme && childEls(theme).flatMap(childEls).find((e) => e.localName === 'clrScheme');
  for (const e of scheme ? childEls(scheme) : []) {
    const v = childEls(e)[0];
    if (v) out.set(e.localName!, v.getAttribute('lastClr') || v.getAttribute('val') || '000000');
  }
  return out;
}

const PRESET: Record<string, string> = { black: '000000', white: 'FFFFFF', red: 'FF0000', green: '008000', blue: '0000FF', yellow: 'FFFF00', gray: '808080', orange: 'FFA500' };

/** DrawingML-Farbe (srgbClr, schemeClr …) samt lumMod, tint, alpha; map übersetzt tx1 → dk1 usw. */
export function drawingColor(holder: El | undefined, theme: Map<string, string>, map: (name: string) => string, phClr?: string): string | undefined {
  const e = holder && childEls(holder).find((c) => /Clr$/.test(c.localName ?? ''));
  if (!e) return undefined;
  const val = e.getAttribute('val') ?? '';
  let hex = e.localName === 'srgbClr' ? val : e.localName === 'sysClr' ? (e.getAttribute('lastClr') || '000000') : e.localName === 'prstClr' ? PRESET[val] : undefined;
  if (e.localName === 'schemeClr') hex = val === 'phClr' ? phClr?.replace('#', '').slice(0, 6) : theme.get(map(val));
  if (!hex) return undefined;
  let c = parseHex(hex);
  let alpha = 1;
  let mul = 1;
  let add = 0;
  for (const m of childEls(e)) {
    const v = Number(m.getAttribute('val')) / 100_000;
    if (m.localName === 'lumMod') mul = v;
    else if (m.localName === 'lumOff') add = v;
    else if (m.localName === 'shade') c = c.map((x) => x * v) as Rgb;
    else if (m.localName === 'tint') c = c.map((x) => 255 - (255 - x) * v) as Rgb;
    else if (m.localName === 'alpha') alpha = v;
  }
  if (mul !== 1 || add) c = lighten(c, mul, add);
  return alpha < 1 ? `${toHex(c)}${Math.round(alpha * 255).toString(16).padStart(2, '0')}` : toHex(c);
}
