/** Das im Office-Editor offene Dokument und die Auswahl darin als Zusammenhang für die nächste Nachricht */
import type { OfficeSelection } from '../office-editors';

export interface OfficeContext {
  path: string;
  selection: OfficeSelection | null;
}

const attr = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/"/g, "'");

export function officeContextBlock(c: OfficeContext | null): string {
  if (!c) return '';
  const where = c.selection?.where ? ` stelle="${attr(c.selection.where)}"` : '';
  // Der Inhalt darf den Block nicht vorzeitig schließen
  const text = (c.selection?.text ?? '').trim().replace(/<\/?dokument/gi, (m) => m.replace('<', '‹'));
  const marked = c.selection && !c.selection.single;
  return `\n\n${marked ? 'Dieses Dokument ist gerade im Editor geöffnet, diese Stelle hat der Nutzer markiert' : 'Dieses Dokument ist gerade im Editor geöffnet'} („hier“, „das“ beziehen sich darauf):\n<dokument pfad="${attr(c.path)}"${where}>${text ? `\n${text}\n` : ''}</dokument>`;
}

/** Kurzfassung für das Kärtchen am Eingabefeld */
export function officeContextLabel(c: OfficeContext): string {
  const name = c.path.split('/').pop()!;
  const s = c.selection;
  if (!s) return name;
  if (s.where) return `${name} · ${s.where}`;
  const t = s.text.replace(/\s+/g, ' ').trim();
  return `${name} · „${t.length > 60 ? `${t.slice(0, 60)} …` : t}“`;
}
