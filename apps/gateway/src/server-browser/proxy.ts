/**
 * Ausgangs-Proxy für den Browser auf dem Server (HTTP und CONNECT). Chromium schickt allen Verkehr
 * hierher; was die Regel nicht erlaubt, endet hier mit 403. Die Adressprüfung für nicht gelistete
 * Hosts passiert beim Verbindungsaufbau selbst (gegen DNS-Rebinding). Protokolliert wird nichts.
 */
import dns from 'node:dns';
import http from 'node:http';
import net from 'node:net';
import os from 'node:os';
import type { Duplex } from 'node:stream';
import { guardedLookup } from '../netguard.js';
import { decide, normalizeHost, type Policy, portOf } from './policy.js';

export interface ProxyOptions {
  policy: Policy;
  host: string;
  port: number;
  /** Ports des Gateways selbst (und des Browsers): auf diesem Rechner nie erreichbar, auch wenn gelistet */
  selfPorts?: number[];
  /** Wer den Proxy benutzen darf (Rechnername); Loopback immer. Ohne Angabe jeder, der den Port erreicht. */
  clientHost?: string;
}

const BLOCKED_PAGE = `<!doctype html><html lang="de"><meta charset="utf-8"><title>Adresse nicht freigegeben</title><body style="font:16px system-ui;max-width:36em;margin:4em auto;padding:0 1em"><h1>Diese Adresse ist nicht freigegeben</h1><p>Der Browser auf dem Server darf diese Seite nicht öffnen. Wenn du sie brauchst, bitte die IT, sie in die Freigabeliste aufzunehmen.</p></body></html>`;

const HOP = new Set(['connection', 'keep-alive', 'proxy-connection', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'transfer-encoding', 'upgrade']);

const isLocal = (address: string): boolean => {
  const a = address.replace(/^::ffff:/i, '');
  if (a === '::1' || a === '::' || a.startsWith('127.') || a.startsWith('0.')) return true;
  return Object.values(os.networkInterfaces()).some((list) => list?.some((i) => i.address === a));
};

type Lookup = (hostname: string, options: any, cb: (err: NodeJS.ErrnoException | null, address?: any, family?: number) => void) => void;

const blockedError = (): NodeJS.ErrnoException => Object.assign(new Error('gesperrt'), { code: 'EBLOCKED' });

export class EgressProxy {
  private server = http.createServer();
  private sockets = new Set<Duplex>();
  private allowedClients?: { at: number; list: string[] };
  port = 0;

  constructor(private o: ProxyOptions) {
    this.server.on('request', (req, res) => void this.onRequest(req, res));
    this.server.on('connect', (req, socket, head) => void this.onConnect(req, socket, head));
    this.server.on('upgrade', (_req, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nContent-Length: 0\r\n\r\n'));
    this.server.on('connection', (s) => this.track(s));
  }

  async listen(): Promise<number> {
    await new Promise<void>((resolve, reject) => {
      this.server.once('error', reject);
      this.server.listen(this.o.port, this.o.host, () => resolve());
    });
    this.port = (this.server.address() as net.AddressInfo).port;
    return this.port;
  }

  async close(): Promise<void> {
    for (const s of this.sockets) s.destroy();
    await new Promise<void>((resolve) => this.server.close(() => resolve()));
  }

  private track(s: Duplex): void {
    this.sockets.add(s);
    s.on('close', () => this.sockets.delete(s));
    s.on('error', () => s.destroy());
  }

  private async clientOk(address: string): Promise<boolean> {
    const a = address.replace(/^::ffff:/i, '');
    if (!this.o.clientHost || a === '::1' || a.startsWith('127.')) return true;
    if (!this.allowedClients || Date.now() - this.allowedClients.at > 10_000) {
      const list = await dns.promises.lookup(this.o.clientHost, { all: true }).catch(() => []);
      this.allowedClients = { at: Date.now(), list: list.map((x) => x.address) };
    }
    return this.allowedClients.list.includes(a);
  }

  /** null = gesperrt; sonst die lookup-Funktion für den Verbindungsaufbau */
  private route(host: string, port: number): { lookup: Lookup } | null {
    const h = normalizeHost(host);
    const kind = decide(this.o.policy, h, port);
    if (!kind) return null;
    const self = [this.port, ...(this.o.selfPorts ?? [])].includes(port);
    const base = (kind === 'public' ? guardedLookup : dns.lookup) as unknown as Lookup;
    // Bei IP-Adressen fragt Node nicht nach; die öffentliche Art ist oben schon geprüft
    if (net.isIP(h) && self && isLocal(h)) return null;
    const lookup: Lookup = (name, options, cb) =>
      base(name, options, (err, address, family) => {
        const all: string[] = Array.isArray(address) ? address.map((x: any) => x.address) : [address];
        if (!err && self && all.some(isLocal)) return cb(blockedError());
        cb(err, address, family);
      });
    return { lookup };
  }

  private async onRequest(req: http.IncomingMessage, res: http.ServerResponse): Promise<void> {
    const deny = () => {
      res.writeHead(403, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', Connection: 'close' });
      res.end(BLOCKED_PAGE);
    };
    if (!(await this.clientOk(req.socket.remoteAddress ?? ''))) return void deny();
    let url: URL;
    try {
      url = new URL(req.url ?? '');
    } catch {
      return void deny();
    }
    if (url.protocol !== 'http:') return void deny();
    const host = normalizeHost(url.hostname);
    const port = portOf(url);
    const route = this.route(host, port);
    if (!route) return void deny();
    const headers: http.OutgoingHttpHeaders = {};
    for (const [k, v] of Object.entries(req.headers)) if (!HOP.has(k) && v !== undefined) headers[k] = v;
    headers.host = url.host;
    const out = http.request({ host, port, path: url.pathname + url.search, method: req.method, headers, lookup: route.lookup as any, agent: false }, (up) => {
      const h: http.OutgoingHttpHeaders = {};
      for (const [k, v] of Object.entries(up.headers)) if (!HOP.has(k) && v !== undefined) h[k] = v;
      res.writeHead(up.statusCode ?? 502, h);
      up.pipe(res);
    });
    out.on('error', (e: NodeJS.ErrnoException) => {
      if (res.headersSent) return void res.destroy();
      if (e.code === 'EBLOCKED') return void deny();
      res.writeHead(502, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Die Seite ist nicht erreichbar.');
    });
    res.on('close', () => out.destroy());
    req.pipe(out);
  }

  private async onConnect(req: http.IncomingMessage, socket: Duplex, head: Buffer): Promise<void> {
    this.track(socket);
    const refuse = (status: string) => socket.end(`HTTP/1.1 ${status}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n`);
    if (!(await this.clientOk((socket as net.Socket).remoteAddress ?? ''))) return void refuse('403 Forbidden');
    const m = /^(\[[^\]]+\]|[^:]+):(\d{1,5})$/.exec(req.url ?? '');
    const port = Number(m?.[2]);
    const route = m ? this.route(m[1]!, port) : null;
    if (!m || !route) return void refuse('403 Forbidden');
    const upstream = net.connect({ host: normalizeHost(m[1]!), port, lookup: route.lookup as any });
    this.track(upstream);
    let open = false;
    upstream.once('connect', () => {
      open = true;
      socket.write('HTTP/1.1 200 Connection Established\r\n\r\n');
      if (head.length) upstream.write(head);
      upstream.pipe(socket);
      socket.pipe(upstream);
    });
    upstream.on('error', (e: NodeJS.ErrnoException) => {
      if (!open) refuse(e.code === 'EBLOCKED' || (e as any).errors?.some((x: any) => x.code === 'EBLOCKED') ? '403 Forbidden' : '502 Bad Gateway');
    });
    upstream.on('close', () => open && socket.destroy());
    socket.on('close', () => upstream.destroy());
  }
}
