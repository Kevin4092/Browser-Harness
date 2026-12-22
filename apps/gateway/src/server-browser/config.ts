/** Konfiguration des Browsers auf dem Server (Block `serverBrowser` bzw. BH_BROWSER_*). */
import { parseAllow } from './policy.js';

export interface ServerBrowserConfig {
  /** Debug-Schnittstelle eines Chromium in eigenem Container, z. B. http://browser:9222 */
  cdpUrl?: string;
  /** Pfad zu einem Chromium, das das Gateway selbst startet */
  executable?: string;
  /** Erlaubte Hosts, optional mit Port; ohne Port nur 80 und 443 */
  allow: string[];
  /** zusätzlich alle öffentlichen Adressen (80 und 443) */
  publicInternet: boolean;
  maxSessions: number;
  idleMinutes: number;
  /** Ausgangs-Proxy: Bindeadresse, Port (0 = frei wählen) und Adresse aus Sicht des Browsers */
  proxyHost: string;
  proxyPort: number;
  proxyUrl?: string;
}

type Raw = Record<string, any>;

const str = (v: unknown): string | undefined => (typeof v === 'string' && v.trim() ? v.trim() : undefined);
const int = (v: unknown, fallback: number, min: number, max: number): number => {
  const n = typeof v === 'string' && v.trim() ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : fallback;
};
const flag = (v: unknown): boolean => v === true || v === 'true' || v === '1';

export function resolveServerBrowser(raw: Raw | undefined, env: NodeJS.ProcessEnv): ServerBrowserConfig | undefined {
  const block: Raw | undefined = raw && typeof raw === 'object' ? raw : undefined;
  const envCdp = str(env.BH_BROWSER_CDP_URL);
  const envExe = str(env.BH_BROWSER_EXECUTABLE);
  if (!block && !envCdp && !envExe) return undefined;

  const cdpUrl = (envCdp ?? (envExe ? undefined : str(block?.cdpUrl)))?.replace(/\/$/, '');
  const executable = envExe ?? (envCdp ? undefined : str(block?.executable));
  if (!cdpUrl && !executable) throw new Error('Browser auf dem Server: Trage unter "serverBrowser" entweder "cdpUrl" oder "executable" ein.');
  if (cdpUrl && executable) throw new Error('Browser auf dem Server: "cdpUrl" und "executable" schließen sich aus.');
  if (cdpUrl && !/^https?:\/\/[^/]+$/.test(cdpUrl)) throw new Error('Browser auf dem Server: "cdpUrl" muss die Form http://rechner:port haben.');

  const list = str(env.BH_BROWSER_ALLOW)?.split(/[\s,]+/) ?? (Array.isArray(block?.allow) ? block.allow : []);
  const allow = list.map((x: unknown) => String(x).trim()).filter(Boolean);
  for (const entry of allow) parseAllow(entry);
  const publicInternet = flag(str(env.BH_BROWSER_PUBLIC_INTERNET) ?? block?.publicInternet);
  if (!allow.length && !publicInternet) {
    throw new Error('Browser auf dem Server: Die Freigabeliste "allow" ist leer und "publicInternet" ist aus – so wäre keine Seite erreichbar. Trage Hosts ein (z. B. "intern.firma.de") oder schalte "publicInternet" ein.');
  }
  const proxy: Raw = block?.proxy ?? {};
  return {
    ...(cdpUrl ? { cdpUrl } : { executable: executable! }),
    allow,
    publicInternet,
    maxSessions: int(str(env.BH_BROWSER_MAX_SESSIONS) ?? block?.maxSessions, 4, 1, 100),
    idleMinutes: int(str(env.BH_BROWSER_IDLE_MINUTES) ?? block?.idleMinutes, 15, 1, 24 * 60),
    proxyHost: str(env.BH_BROWSER_PROXY_HOST) ?? str(proxy.host) ?? '127.0.0.1',
    proxyPort: int(str(env.BH_BROWSER_PROXY_PORT) ?? proxy.port, 0, 0, 65535),
    proxyUrl: str(env.BH_BROWSER_PROXY_URL) ?? str(proxy.url),
  };
}
