/**
 * Text aus einer angehängten Fremddatei gewinnen (Worker). Nur lesen, nichts schreiben.
 * Rumpf aus AP0 – die Umsetzung folgt in AP1 (documents.detect/extract wie runtime.extractText, OCR für Bilder).
 */
import type { DocumentService } from '@bh/agent-core';

export interface UploadDeps {
  documents?: DocumentService;
  /** Texterkennung für Bilder; fehlt, wenn auf dem Server keine OCR eingerichtet ist */
  ocr?: (base64: string, mime: string) => Promise<{ text: string }>;
}

export interface UploadResult {
  text: string;
  kind: string;
  truncated: boolean;
  pages?: number;
}

export async function extractUpload(_deps: UploadDeps, _arg: { name: string; data: ArrayBuffer }): Promise<UploadResult> {
  throw new Error('Anhängen ist noch nicht verfügbar.');
}
