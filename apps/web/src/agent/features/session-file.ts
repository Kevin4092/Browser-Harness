/**
 * Sitzungsdatei (`<Titel>.bhsitzung.json`): Export aus einem SessionRecord und strenger Import.
 * Rumpf aus AP0 – die Umsetzung folgt in AP2.
 */
import type { PermissionMode } from '@bh/agent-core';
import type { SessionRecord } from '../protocol';

export const SESSION_FILE_FORMAT = 'browser-harness-sitzung';
export const SESSION_FILE_VERSION = 1;

/** Inhalt der Sitzungsdatei (JSON-Text). Ohne withSteps fallen tool-Nachrichten und tool_calls weg. */
export function toSessionFile(_record: SessionRecord, _opts: { withSteps: boolean; now?: number }): string {
  throw new Error('Weitergeben ist noch nicht verfügbar.');
}

/** Rahmen für eine importierte Sitzung (vom Runtime gesetzt, nicht aus der Datei) */
export interface ImportContext {
  /** neue Sitzungskennung */
  id: string;
  mode: PermissionMode;
  modelId: string;
  /** bekannte Assistenten; ein unbekannter wird entfernt */
  assistantIds: string[];
  now: number;
}

/** Datei streng prüfen und als neue lokale Sitzung aufbereiten (folders leer, Titel mit „(importiert)“) */
export function importSessionRecord(_json: string, _ctx: ImportContext): SessionRecord {
  throw new Error('Sitzung importieren ist noch nicht verfügbar.');
}
