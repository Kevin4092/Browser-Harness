/** Antwort als Word- oder PDF-Datei erzeugen (Worker, Dokumentdienst). */
import type { DocumentService } from '@bh/agent-core';

export async function renderDocument(documents: DocumentService | undefined, arg: { format: 'docx' | 'pdf'; markdown: string; title?: string }): Promise<ArrayBuffer> {
  if (!documents) throw new Error('Der Dokumentdienst ist nicht verfügbar.');
  const bytes = await documents.create({ format: arg.format, markdown: arg.markdown, title: arg.title });
  return bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
}
