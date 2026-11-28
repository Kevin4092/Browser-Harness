/**
 * Anhängen: Herkunft einer abgelegten Datei bestimmen (resolveDropped), Grenzen und Budget.
 * Rumpf aus AP0 – die Umsetzung folgt in AP1. Das Blockformat liegt in ./attachment-format.ts.
 */
export type DropOrigin = { kind: 'mention'; path: string } | { kind: 'attachment'; file: File };

export async function resolveDropped(_items: DataTransferItemList | File[]): Promise<DropOrigin[]> {
  throw new Error('Anhängen ist noch nicht verfügbar.');
}
