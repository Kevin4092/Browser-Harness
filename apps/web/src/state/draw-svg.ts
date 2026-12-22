/**
 * SVG → PNG für das Werkzeug DrawImage. Gezeichnet wird über ein <img> aus einem Blob:
 * Darin laufen keine Skripte und es wird nichts nachgeladen, auch keine Schriften der Seite.
 */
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

export async function drawSvg(svg: string, opts: { background?: string }): Promise<{ png: Uint8Array; preview: string; width: number; height: number }> {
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
    // Karo hinter durchsichtigen Flächen
    s.fillStyle = '#fff';
    s.fillRect(0, 0, small.width, small.height);
    s.fillStyle = '#e6e6e6';
    for (let y = 0; y * 16 < small.height; y++) for (let x = y % 2; x * 16 < small.width; x += 2) s.fillRect(x * 16, y * 16, 16, 16);
    s.drawImage(canvas, 0, 0, small.width, small.height);
    return { png: new Uint8Array(await blob.arrayBuffer()), preview: small.toDataURL('image/png'), width, height };
  } finally {
    URL.revokeObjectURL(url);
  }
}
