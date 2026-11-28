/**
 * Kärtchen der Anhänge: unter dem Eingabefeld (mit „wird gelesen …“ und X) und in der gesendeten Nachricht.
 * Rumpf aus AP0 – die Umsetzung folgt in AP1.
 */
export interface AttachmentChip {
  name: string;
  kind?: string;
  /** Text wird noch gewonnen */
  pending?: boolean;
  error?: string;
}

export function AttachmentChips(_props: { items: AttachmentChip[]; onRemove?: (index: number) => void }) {
  return null;
}
