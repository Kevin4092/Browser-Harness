/**
 * SSRF-Schutz für den Webabruf: nur http/https, nur öffentliche Ziele.
 * Die Adressprüfung passiert beim Verbindungsaufbau selbst (eigene lookup-Funktion), damit
 * ein zweiter DNS-Treffer („DNS-Rebinding“) nicht an der Prüfung vorbeikommt.
 */
import dns from 'node:dns';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';

export class HttpError extends Error {
  constructor(
    public status: number,
    message: string,
  ) {
    super(message);
    this.name = 'HttpError';
  }
}

const blocked = new net.BlockList();
for (const [n, p] of [
  ['0.0.0.0', 8],
  ['10.0.0.0', 8],
  ['100.64.0.0', 10],
  ['127.0.0.0', 8],
  ['169.254.0.0', 16],
  ['172.16.0.0', 12],
  ['192.0.0.0', 24],
  ['192.0.2.0', 24],
  ['192.168.0.0', 16],
  ['198.18.0.0', 15],
  ['198.51.100.0', 24],
  ['203.0.113.0', 24],
  ['224.0.0.0', 4],
  ['240.0.0.0', 4],
] as const)
  blocked.addSubnet(n, p, 'ipv4');
for (const [n, p] of [
  ['::', 128],
  ['::1', 128],
  ['64:ff9b::', 96], // NAT64
  ['100::', 64],
  ['2001::', 32], // Teredo
  ['2001:db8::', 32],
  ['2002::', 16], // 6to4
  ['fc00::', 7],
  ['fe80::', 10],
  ['fec0::', 10],
  ['ff00::', 8],
] as const)
  blocked.addSubnet(n, p, 'ipv6');

/** true, wenn die Adresse im öffentlichen Internet liegt. */
export function isPublicIp(ip: string): boolean {
  const v = net.isIP(ip);
  if (v === 0) return false;
  if (v === 6 && /^(?:0{0,4}:){2,5}ffff:/i.test(ip)) return false; // IPv4-gemappt (::ffff:a.b.c.d): pauschal sperren
  return !blocked.check(ip, v === 4 ? 'ipv4' : 'ipv6');
}

export function hostMatches(host: string, patterns: string[]): boolean {
  const h = host.toLowerCase().replace(/\.$/, '');
  return patterns.some((p) => {
    const x = p.toLowerCase().replace(/^\*\./, '').replace(/^\./, '');
    return h === x || h.endsWith('.' + x);
  });
}

export interface FetchPolicy {
  allowlist: string[];
  blocklist: string[];
  maxBytes: number;
  timeoutMs: number;
  maxRedirects: number;
  signal?: AbortSignal;
}

/** Prüft eine URL vor dem Abruf (Schema, Zugangsdaten, Listen, IP-Literale). */
export function checkUrl(u: URL, policy: Pick<FetchPolicy, 'allowlist' | 'blocklist'>): void {
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new HttpError(400, 'Es sind nur http- und https-Adressen erlaubt.');
  if (u.username || u.password) throw new HttpError(400, 'Adressen mit Zugangsdaten sind nicht erlaubt.');
  const host = u.hostname.replace(/^\[|\]$/g, '');
  if (!host) throw new HttpError(400, 'Ungültige Adresse.');
  if (policy.blocklist.length && hostMatches(host, policy.blocklist)) throw new HttpError(403, `Der Host ${host} ist gesperrt.`);
  if (policy.allowlist.length && !hostMatches(host, policy.allowlist)) throw new HttpError(403, `Der Host ${host} steht nicht auf der Freigabeliste.`);
  if (net.isIP(host)) {
    if (!isPublicIp(host)) throw new HttpError(403, 'Zugriff auf interne Adressen ist nicht erlaubt.');
  } else if (/^localhost$|\.localhost$|\.local$|\.internal$/i.test(host)) {
    throw new HttpError(403, 'Zugriff auf interne Adressen ist nicht erlaubt.');
  }
}

/** lookup-Funktion, die nur öffentliche Adressen zulässt. */
export function guardedLookup(
  hostname: string,
  options: dns.LookupOptions | number | undefined,
  cb: (err: NodeJS.ErrnoException | null, address?: any, family?: number) => void,
): void {
  const opts = typeof options === 'object' && options ? options : {};
  dns.lookup(hostname, { all: true, family: typeof options === 'number' ? options : opts.family }, (err, addrs) => {
    if (err) return cb(err);
    const list = addrs as dns.LookupAddress[];
    if (!list.length || list.some((a) => !isPublicIp(a.address))) {
      const e = new Error('Zugriff auf interne Adressen ist nicht erlaubt.') as NodeJS.ErrnoException;
      e.code = 'EBLOCKED';
      return cb(e);
    }
    if (opts.all) return cb(null, list);
    cb(null, list[0]!.address, list[0]!.family);
  });
}

export interface PageResponse {
  url: string;
  status: number;
  contentType: string;
  body: Buffer;
  truncated: boolean;
}

function requestOnce(u: URL, policy: FetchPolicy): Promise<{ res: http.IncomingMessage; req: http.ClientRequest }> {
  return new Promise((resolve, reject) => {
    const mod = u.protocol === 'https:' ? https : http;
    const req = mod.request(
      u,
      {
        method: 'GET',
        lookup: guardedLookup as any,
        signal: policy.signal,
        timeout: policy.timeoutMs,
        headers: {
          'User-Agent': 'BrowserHarness-Gateway/0.1 (+interner Webabruf)',
          Accept: 'text/html,application/xhtml+xml,text/plain,text/markdown,application/json;q=0.9,*/*;q=0.1',
          'Accept-Encoding': 'identity',
          'Accept-Language': 'de,en;q=0.7',
        },
      },
      (res) => resolve({ res, req }),
    );
    req.on('timeout', () => req.destroy(new HttpError(504, 'Zeitüberschreitung beim Abruf der Seite.')));
    req.on('error', (e: any) => {
      if (e instanceof HttpError) return reject(e);
      if (e?.code === 'EBLOCKED') return reject(new HttpError(403, 'Zugriff auf interne Adressen ist nicht erlaubt.'));
      if (e?.name === 'AbortError') return reject(e);
      reject(new HttpError(502, `Seite nicht erreichbar: ${e?.code ?? e?.message ?? 'unbekannter Fehler'}`));
    });
    req.end();
  });
}

/** Ruft eine öffentliche Seite ab; Weiterleitungen werden einzeln geprüft. */
export async function fetchPublic(rawUrl: string, policy: FetchPolicy): Promise<PageResponse> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new HttpError(400, 'Ungültige Adresse.');
  }
  for (let hop = 0; hop <= policy.maxRedirects; hop++) {
    checkUrl(url, policy);
    const { res, req } = await requestOnce(url, policy);
    const status = res.statusCode ?? 0;
    if (status >= 300 && status < 400 && res.headers.location) {
      res.resume();
      try {
        url = new URL(res.headers.location, url);
      } catch {
        throw new HttpError(502, 'Ungültige Weiterleitung.');
      }
      continue;
    }
    if (status < 200 || status >= 300) {
      res.resume();
      throw new HttpError(502, `Die Seite antwortete mit Status ${status}.`);
    }
    const chunks: Buffer[] = [];
    let size = 0;
    let truncated = false;
    await new Promise<void>((resolve, reject) => {
      res.on('data', (c: Buffer) => {
        if (size + c.length > policy.maxBytes) {
          chunks.push(c.subarray(0, policy.maxBytes - size));
          size = policy.maxBytes;
          truncated = true;
          req.destroy();
          resolve();
          return;
        }
        chunks.push(c);
        size += c.length;
      });
      res.on('end', resolve);
      res.on('close', resolve);
      res.on('error', (e) => (truncated ? resolve() : reject(new HttpError(502, `Abruf unterbrochen: ${e.message}`))));
    });
    return { url: url.toString(), status, contentType: String(res.headers['content-type'] ?? ''), body: Buffer.concat(chunks), truncated };
  }
  throw new HttpError(502, 'Zu viele Weiterleitungen.');
}
