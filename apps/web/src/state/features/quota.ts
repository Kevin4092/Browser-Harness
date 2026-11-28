/**
 * Eigenes Tageskontingent: Laden, Anzeigeformat, Schwellenhinweise. Rein funktional bis auf loadQuota
 * und den Merker für den Hinweis. Darf `app` nicht importieren (app.ts importiert dieses Modul).
 */
import type { GatewayClient, OwnUsage } from '@bh/model-client';
import { formatTokens } from '../tool-describe';

/** localStorage-Schlüssel: Tag (Serverzeit), an dem der Hinweis zuletzt erschien */
const WARNED_KEY = 'bh-kontingent-hinweis';

export interface QuotaView {
  /** Rest in Prozent, abgerundet; 0 nur, wenn wirklich nichts mehr übrig ist */
  percent: number;
  label: string;
  title: string;
  /** unter 20 % */
  low: boolean;
  exhausted: boolean;
}

/** Eigenen Verbrauch von heute laden; null, wenn nicht verfügbar */
export async function loadQuota(gateway: Pick<GatewayClient, 'ownUsage'>): Promise<OwnUsage | null> {
  try {
    const q = await gateway.ownUsage();
    return typeof q?.limit === 'number' && typeof q.used === 'number' ? q : null;
  } catch {
    return null;
  }
}

/** „2 Mio.“ statt „2,0 Mio.“ */
const tokens = (n: number) => formatTokens(n).replace(',0 ', ' ');

/** Anzeigewerte; null, wenn nichts anzuzeigen ist (unbekannt oder limit = 0) */
export function quotaView(quota: OwnUsage | null): QuotaView | null {
  if (!quota || !(quota.limit > 0)) return null;
  const { limit, used } = quota;
  const remaining = Math.max(0, limit - used);
  const percent = remaining ? Math.max(1, Math.floor((remaining * 100) / limit)) : 0;
  return {
    percent,
    label: `Heute noch ${percent} %`,
    title: `${tokens(used)} von ${tokens(limit)} Token verbraucht. Neues Kontingent ab morgen.`,
    low: remaining * 100 < limit * 20,
    exhausted: remaining === 0,
  };
}

/** Zeile für /kosten (Markdown); null, wenn nichts anzuzeigen ist (z. B. limit = 0) */
export function quotaLine(quota: OwnUsage | null): string | null {
  const view = quotaView(quota);
  return view ? `**Tageskontingent:** ${view.label}. ${view.title}` : null;
}

type Store = Pick<Storage, 'getItem' | 'setItem'>;

function browserStorage(): Store | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

let warnedInMemory = '';

/** true beim ersten Aufruf für diesen Tag; ohne nutzbaren Speicher gilt das je Seitenaufruf */
function firstTimeOn(day: string, storage: Store | undefined): boolean {
  try {
    if (storage) {
      if (storage.getItem(WARNED_KEY) === day) return false;
      storage.setItem(WARNED_KEY, day);
      return true;
    }
  } catch {
    /* Speicher gesperrt oder voll */
  }
  if (warnedInMemory === day) return false;
  warnedInMemory = day;
  return true;
}

/**
 * Hinweis bei knappem Kontingent (höchstens einmal am Tag); null, wenn keiner fällig ist.
 * Bei 0 gibt es keinen: dann steht der Hinweis über der Eingabe (QuotaBanner).
 */
export function quotaWarning(quota: OwnUsage | null, storage: Store | undefined = browserStorage()): string | null {
  const view = quotaView(quota);
  if (!quota || !view || !view.low || view.exhausted) return null;
  return firstTimeOn(quota.day, storage) ? `Dein Tageskontingent ist fast aufgebraucht (noch ${view.percent} %).` : null;
}
