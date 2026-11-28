/**
 * Eigenes Tageskontingent: Laden, Anzeigeformat, Schwellenhinweise. Rein funktional bis auf loadQuota.
 * Rumpf aus AP0 – die Umsetzung folgt in AP5.
 */
import type { GatewayClient, OwnUsage } from '@bh/model-client';

/** Eigenen Verbrauch von heute laden; null, wenn nicht verfügbar */
export async function loadQuota(_gateway: Pick<GatewayClient, 'ownUsage'>): Promise<OwnUsage | null> {
  return null;
}

/** Zeile für /kosten (Markdown); null, wenn nichts anzuzeigen ist (z. B. limit = 0) */
export function quotaLine(_quota: OwnUsage | null): string | null {
  return null;
}

/** Hinweis bei knappem Kontingent (höchstens einmal am Tag); null, wenn keiner fällig ist */
export function quotaWarning(_quota: OwnUsage | null): string | null {
  return null;
}
