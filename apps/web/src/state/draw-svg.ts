/**
 * SVG → PNG für das Werkzeug DrawImage. Gezeichnet wird über ein <img> aus einem Blob:
 * Darin laufen keine Skripte und es wird nichts nachgeladen, auch keine Schriften der Seite.
 */
import type { EmptyEdges, Services } from '@bh/agent-core';

const PREVIEW_SIDE = 1000;
const fonts = new Map<number, Promise<string>>();

/** Hausschrift als @font-face mit data:-URL; leer, wenn der Server sie nicht hat */
function fontFace(weight: 400 | 700): Promise<string> {
  let face = fonts.get(weight);
  if (!face) {
    face = (async () => {
      const res = await fetch(`/schriften/Montserrat-${weight === 700 ? 'Bold' : 'Regular'}.ttf`);
      if (!res.ok) throw new Error(String(res.status));
      const blob = await res.blob();
      const url = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result as string);
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(blob);
      });
      return `@font-face{font-family:"Montserrat";font-weight:${weight};src:url(${url})}`;
    })().catch(() => {
      fonts.delete(weight);
      return '';
    });
    fonts.set(weight, face);
  }
  return face;
}

export async function embedFonts(svg: string): Promise<string> {
  if (!/<(\w+:)?text[\s>]/.test(svg) || !/montserrat/i.test(svg)) return svg;
  const bold = /font-weight\s*[=:]\s*["']?\s*(bold|[6-9]00)|font\s*:[^;"'}]*\b(bold|[6-9]00)\b/i.test(svg);
  const faces = await Promise.all(bold ? [fontFace(400), fontFace(700)] : [fontFace(400)]);
  return svg.replace(/<svg[^>]*?(?=\/?>)/, (open) => `${open}><style>${faces.join('')}</style`);
}

function canvasOf(width: number, height: number): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const g = canvas.getContext('2d');
  if (!g) throw new Error('Zeichenfläche nicht verfügbar.');
  return [canvas, g];
}

/** Wie viel am Rand ist nur Hintergrund? Ohne einheitlichen Grund (Verlauf, Foto) nichts. */
export function emptyEdges(px: Uint8ClampedArray, w: number, h: number): EmptyEdges {
  const same = (x: number, y: number) => {
    const i = (y * w + x) * 4;
    return Math.abs(px[i + 3]! - px[3]!) < 12 && (px[3]! < 12 || (Math.abs(px[i]! - px[0]!) < 12 && Math.abs(px[i + 1]! - px[1]!) < 12 && Math.abs(px[i + 2]! - px[2]!) < 12));
  };
  let [top, bottom, left, right] = [h, 0, w, 0];
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (!same(x, y)) [top, bottom, left, right] = [Math.min(top, y), Math.max(bottom, y + 1), Math.min(left, x), Math.max(right, x + 1)];
  if (bottom === 0) return { top: 0, right: 0, bottom: 0, left: 0 };
  return { top: top / h, right: 1 - right / w, bottom: 1 - bottom / h, left: left / w };
}

export async function drawSvg(svg: string, opts: { background?: string }): ReturnType<NonNullable<Services['drawSvg']>> {
  const url = URL.createObjectURL(new Blob([await embedFonts(svg)], { type: 'image/svg+xml' }));
  try {
    const img = new Image();
    img.src = url;
    await img.decode().catch(() => {
      throw new Error('Der Browser kann dieses SVG nicht darstellen.');
    });
    const { naturalWidth: width, naturalHeight: height } = img;
    const [canvas, g] = canvasOf(width, height);
    if (opts.background) {
      g.fillStyle = opts.background;
      g.fillRect(0, 0, width, height);
    }
    g.drawImage(img, 0, 0, width, height);
    const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, 'image/png'));
    if (!blob) throw new Error('Das Bild ist zu groß.');

    const scale = Math.min(1, PREVIEW_SIDE / Math.max(width, height));
    const [small, s] = canvasOf(Math.max(1, Math.round(width * scale)), Math.max(1, Math.round(height * scale)));
    s.drawImage(canvas, 0, 0, small.width, small.height);
    const empty = emptyEdges(s.getImageData(0, 0, small.width, small.height).data, small.width, small.height);
    // Karo hinter durchsichtigen Flächen
    s.fillStyle = '#fff';
    s.fillRect(0, 0, small.width, small.height);
    s.fillStyle = '#e6e6e6';
    for (let y = 0; y * 16 < small.height; y++) for (let x = y % 2; x * 16 < small.width; x += 2) s.fillRect(x * 16, y * 16, 16, 16);
    s.drawImage(canvas, 0, 0, small.width, small.height);
    return { png: new Uint8Array(await blob.arrayBuffer()), preview: small.toDataURL('image/png'), width, height, empty };
  } finally {
    URL.revokeObjectURL(url);
  }
}
