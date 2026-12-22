/**
 * Pfade sind intern immer relativ zum Arbeitsbereich, mit "/" getrennt,
 * ohne führenden Schrägstrich. Der Wurzelordner ist "".
 */

export class PathError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathError';
  }
}

/** Normalisiert einen Pfad und verhindert, dass er den Arbeitsbereich verlässt. */
export function normalizePath(input: string): string {
  if (typeof input !== 'string') throw new PathError('Pfad fehlt');
  let p = input.replace(/\\/g, '/').trim();
  if (p.startsWith('./')) p = p.slice(2);
  p = p.replace(/^\/+/, '');
  const out: string[] = [];
  for (const seg of p.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') {
      if (out.length === 0) throw new PathError(`Pfad verlässt den Arbeitsordner: ${input}`);
      out.pop();
      continue;
    }
    if (/[\x00-\x1f<>:"|?*]/.test(seg)) throw new PathError(`Ungültiges Zeichen im Pfad: ${input}`);
    out.push(seg);
  }
  return out.join('/');
}

export function joinPath(...parts: string[]): string {
  return normalizePath(parts.filter(Boolean).join('/'));
}

export function dirname(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i < 0 ? '' : p.slice(0, i);
}

export function basename(path: string): string {
  const p = normalizePath(path);
  const i = p.lastIndexOf('/');
  return i < 0 ? p : p.slice(i + 1);
}

/** Dateiendung in Kleinbuchstaben ohne Punkt, z. B. "pdf". */
export function extname(path: string): string {
  const b = basename(path);
  const i = b.lastIndexOf('.');
  return i <= 0 ? '' : b.slice(i + 1).toLowerCase();
}

export function splitPath(path: string): string[] {
  const p = normalizePath(path);
  return p === '' ? [] : p.split('/');
}

/** true, wenn `child` gleich `parent` ist oder darin liegt. */
export function isInside(child: string, parent: string): boolean {
  const c = normalizePath(child);
  const p = normalizePath(parent);
  return p === '' || c === p || c.startsWith(p + '/');
}

/** Macht aus beliebigem Text einen Datei- oder Ordnernamen, den auch Windows annimmt. */
export function safeName(name: string): string {
  const s = name
    .normalize('NFC')
    .replace(/[\x00-\x1f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/, '')
    .trim();
  if (!s) return 'unbenannt';
  return /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}
