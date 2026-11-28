/**
 * Menüknopf „Speichern“ an einer Antwort: Als Word-Dokument, Als PDF, Drucken …
 * Rumpf aus AP0 – die Umsetzung folgt in AP8.
 */
import type { ConvItem } from '../../state/conversation';

export function SaveMenu(_props: { item: Extract<ConvItem, { kind: 'assistant' }> }) {
  return null;
}
