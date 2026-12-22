/**
 * Welche Ziele der Browser erreichen darf. Dieselbe Regel gilt im Ausgangs-Proxy (die eigentliche Sperre)
 * und vorab bei Adresseingaben (für verständliche Meldungen).
 */
import net from 'node:net';
import { isPublicIp } from '../netguard.js';

export interface AllowRule {
  host: string;
  /** `*.domain` = alle Unterdomains */
  wildcard: boolean;
  /** ohne Angabe nur 80 und 443 */
  port?: number;
}

export function parseAllow(entry: string): AllowRule {
  const m = /^(\*\.)?(\[[0-9a-f:.]+\]|[a-z0-9_-]+(?:\.[a-z0-9_-]+)*)\.?(?::(\d{1,5}))?$/i.exec(entry.trim());
  const port = m?.[3] ? Number(m[3]) : undefined;
  if (!m || (port !== undefined && (port < 1 || port > 65535))) {
    throw new Error(`Browser auf dem Server: "${entry}" ist kein gültiger Eintrag der Freigabeliste. Erlaubt sind z. B. "intern.firma.de", "*.atlassian.net" oder "intern:8443" (ohne http://).`);
  }
  return { host: normalizeHost(m[2]!), wildcard: !!m[1], ...(port ? { port } : {}) };
}

export const normalizeHost = (host: string): string => host.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');

export interface Policy {
  rules: AllowRule[];
  publicInternet: boolean;
}

export const makePolicy = (allow: string[], publicInternet: boolean): Policy => ({ rules: allow.map(parseAllow), publicInternet });

export function isListed(policy: Policy, host: string, port: number): boolean {
  const h = normalizeHost(host);
  return policy.rules.some((r) => (r.wildcard ? h.endsWith(`.${r.host}`) : h === r.host) && (r.port ? r.port === port : port === 80 || port === 443));
}

/**
 * listed = steht in der Freigabeliste (auch private Adressen), public = nur, wenn die Adresse öffentlich ist
 * (beim Verbindungsaufbau prüfen), null = gesperrt.
 */
export function decide(policy: Policy, host: string, port: number): 'listed' | 'public' | null {
  const h = normalizeHost(host);
  if (isListed(policy, h, port)) return 'listed';
  if (!policy.publicInternet || (port !== 80 && port !== 443)) return null;
  if (net.isIP(h)) return isPublicIp(h) ? 'public' : null;
  return 'public';
}

export function portOf(u: URL): number {
  return Number(u.port) || (u.protocol === 'https:' || u.protocol === 'wss:' ? 443 : 80);
}
