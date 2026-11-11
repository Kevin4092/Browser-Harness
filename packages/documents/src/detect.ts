import { extname } from '@bh/fs';
import type { DocumentKind } from '@bh/agent-core';

const TEXT_EXT = new Set([
  'txt', 'md', 'markdown', 'csv', 'tsv', 'json', 'jsonl', 'xml', 'html', 'htm', 'yaml', 'yml', 'log', 'ini', 'cfg',
  'toml', 'rtf', 'tex', 'srt', 'vtt', 'js', 'mjs', 'cjs', 'ts', 'tsx', 'jsx', 'css', 'scss', 'py', 'java', 'c', 'h',
  'cpp', 'cs', 'go', 'rs', 'rb', 'php', 'sh', 'bat', 'ps1', 'sql', 'vue', 'svelte', 'svg', 'env', 'properties', 'gitignore',
]);
const IMAGE_EXT = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'tif', 'tiff', 'heic', 'avif']);
const ODF_EXT = new Set(['odt', 'odp', 'ods', 'ott', 'otp']);

export const SPREADSHEET_EXT = new Set(['xlsx', 'xlsm', 'xltx', 'xls', 'ods', 'csv', 'tsv']);

function startsWith(b: Uint8Array, sig: number[]): boolean {
  return b.length >= sig.length && sig.every((v, i) => b[i] === v);
}

export function isPdfMagic(b: Uint8Array): boolean {
  // %PDF darf laut Spezifikation innerhalb der ersten 1024 Bytes stehen
  const n = Math.min(b.length, 1024) - 4;
  for (let i = 0; i <= n; i++) {
    if (b[i] === 0x25 && b[i + 1] === 0x50 && b[i + 2] === 0x44 && b[i + 3] === 0x46) return true;
  }
  return false;
}

export function isZipMagic(b: Uint8Array): boolean {
  return startsWith(b, [0x50, 0x4b, 0x03, 0x04]) || startsWith(b, [0x50, 0x4b, 0x05, 0x06]);
}

export function isOle2Magic(b: Uint8Array): boolean {
  return startsWith(b, [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1]);
}

export function imageKindFromMagic(b: Uint8Array): boolean {
  return (
    startsWith(b, [0x89, 0x50, 0x4e, 0x47]) ||
    startsWith(b, [0xff, 0xd8, 0xff]) ||
    startsWith(b, [0x47, 0x49, 0x46, 0x38]) ||
    startsWith(b, [0x42, 0x4d]) ||
    startsWith(b, [0x49, 0x49, 0x2a, 0x00]) ||
    startsWith(b, [0x4d, 0x4d, 0x00, 0x2a]) ||
    (startsWith(b, [0x52, 0x49, 0x46, 0x46]) && b.length >= 12 && b[8] === 0x57 && b[9] === 0x45 && b[10] === 0x42 && b[11] === 0x50)
  );
}

/** Heuristik: enthält der Anfang Null-Bytes, ist es keine Textdatei (UTF-16 mit BOM ausgenommen). */
export function looksBinary(head: Uint8Array): boolean {
  if (head.length >= 2 && ((head[0] === 0xff && head[1] === 0xfe) || (head[0] === 0xfe && head[1] === 0xff))) return false;
  const n = Math.min(head.length, 4096);
  for (let i = 0; i < n; i++) if (head[i] === 0) return true;
  return false;
}

/** Erkennt die Dokumentart nach Endung und (falls vorhanden) Magic Bytes. */
export function detectKind(path: string, head?: Uint8Array): DocumentKind {
  const ext = extname(path);

  // Magic Bytes haben Vorrang, wenn sie eindeutig sind
  if (head && head.length >= 4) {
    if (isPdfMagic(head) && (ext === 'pdf' || !TEXT_EXT.has(ext))) return 'pdf';
    if (imageKindFromMagic(head)) return 'image';
    if (isOle2Magic(head)) {
      if (ext === 'msg') return 'email';
      if (ext === 'xls' || ext === 'xlt') return 'xlsx';
      if (ext === 'doc' || ext === 'ppt' || ext === 'dot' || ext === 'pps') return 'legacy-office';
      return 'legacy-office';
    }
    if (isZipMagic(head)) {
      switch (ext) {
        case 'docx': case 'docm': case 'dotx': return 'docx';
        case 'xlsx': case 'xlsm': case 'xltx': return 'xlsx';
        case 'pptx': case 'pptm': case 'potx': case 'ppsx': return 'pptx';
        default:
          if (ODF_EXT.has(ext)) return ext === 'ods' ? 'xlsx' : 'odf';
          return 'binary';
      }
    }
  }

  switch (ext) {
    case 'pdf': return 'pdf';
    case 'docx': case 'docm': case 'dotx': return 'docx';
    case 'xlsx': case 'xlsm': case 'xltx': case 'xls': case 'xlt': case 'ods': return 'xlsx';
    case 'pptx': case 'pptm': case 'potx': case 'ppsx': return 'pptx';
    case 'odt': case 'odp': case 'ott': case 'otp': return 'odf';
    case 'eml': case 'msg': return 'email';
    case 'doc': case 'dot': case 'ppt': case 'pps': return 'legacy-office';
    default:
  }
  if (IMAGE_EXT.has(ext)) return 'image';
  if (TEXT_EXT.has(ext)) return head && looksBinary(head) ? 'binary' : 'text';
  // CSV/TSV laufen als Text (ohne Blattstruktur) — ausgenommen in extract(), das Tabellen eigens behandelt
  if (head) return looksBinary(head) ? 'binary' : 'text';
  return ext === '' ? 'text' : 'binary';
}
