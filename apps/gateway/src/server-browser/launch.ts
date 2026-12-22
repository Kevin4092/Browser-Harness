/**
 * Verbindung zum Chromium: entweder ein eigener Container (cdpUrl) oder ein selbst gestarteter Prozess
 * mit temporärem Profil. Die Chromium-Sandbox bleibt an, die Debug-Schnittstelle nur auf 127.0.0.1.
 */
import { type ChildProcess, spawn } from 'node:child_process';
import dns from 'node:dns';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Cdp, CdpError } from './cdp.js';
import type { ServerBrowserConfig } from './config.js';

export interface BrowserConnection {
  cdp: Cdp;
  /** Debug-Port eines selbst gestarteten Browsers (für den Proxy gesperrt) */
  debugPort?: number;
  close(): Promise<void>;
}

/** Schalter, die für jede Art von Start gelten: kein Weg am Proxy vorbei, keine Hintergrunddienste */
export function chromiumArgs(proxyUrl: string, profileDir: string): string[] {
  const proxy = new URL(proxyUrl);
  return [
    '--headless=new',
    '--remote-debugging-port=0',
    '--remote-debugging-address=127.0.0.1',
    `--user-data-dir=${profileDir}`,
    `--proxy-server=${proxyUrl}`,
    '--proxy-bypass-list=<-loopback>',
    `--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE ${proxy.hostname}`,
    '--disable-quic',
    '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--webrtc-ip-handling-policy=disable_non_proxied_udp',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-domain-reliability',
    '--disable-sync',
    '--disable-extensions',
    '--disable-breakpad',
    '--disable-features=Translate,MediaRouter,OptimizationHints,AutofillServerCommunication,DnsOverHttps',
    '--no-first-run',
    '--no-default-browser-check',
    '--password-store=basic',
    '--mute-audio',
    '--lang=de-DE',
    'about:blank',
  ];
}

async function startLocal(executable: string, proxyUrl: string): Promise<BrowserConnection> {
  const dir = await fs.promises.mkdtemp(path.join(os.tmpdir(), 'bh-browser-'));
  let child: ChildProcess;
  let stderr = '';
  try {
    child = spawn(executable, chromiumArgs(proxyUrl, dir), { stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, LANGUAGE: 'de' } });
  } catch {
    await fs.promises.rm(dir, { recursive: true, force: true });
    throw new CdpError('Der Browser auf dem Server konnte nicht gestartet werden.');
  }
  child.stderr?.on('data', (d) => (stderr = (stderr + d).slice(-4000)));
  let exited = false;
  const gone = new Promise<void>((resolve) => {
    child.once('exit', () => {
      exited = true;
      resolve();
    });
    child.once('error', () => {
      exited = true;
      resolve();
    });
  });
  const kill = () => child.kill('SIGKILL');
  process.once('exit', kill);
  const cleanup = async () => {
    process.removeListener('exit', kill);
    if (!exited) {
      child.kill('SIGTERM');
      const hard = setTimeout(kill, 3000);
      await gone;
      clearTimeout(hard);
    }
    await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => undefined);
  };
  try {
    const portFile = path.join(dir, 'DevToolsActivePort');
    let lines: string[] = [];
    for (let i = 0; i < 200 && !exited; i++) {
      lines = await fs.promises.readFile(portFile, 'utf8').then((t) => t.split('\n'), () => []);
      if (lines.length >= 2) break;
      await new Promise((r) => setTimeout(r, 100));
    }
    if (lines.length < 2) {
      // Die Ausgabe von Chromium enthält keine Seiteninhalte, hilft aber bei der Einrichtung (Sandbox, Bibliotheken)
      console.error(`Browser auf dem Server: Start fehlgeschlagen.\n${stderr}`);
      throw new CdpError('Der Browser auf dem Server konnte nicht gestartet werden.');
    }
    const debugPort = Number(lines[0]);
    const cdp = await Cdp.connect(`ws://127.0.0.1:${debugPort}${lines[1]}`);
    return {
      cdp,
      debugPort,
      close: async () => {
        await cdp.send('Browser.close', {}, undefined, 2000).catch(() => undefined);
        cdp.close();
        await cleanup();
      },
    };
  } catch (e) {
    await cleanup();
    throw e;
  }
}

/** Chromium nimmt nur eine IP-Adresse oder "localhost" als Host an, deshalb wird der Name vorher aufgelöst */
async function connectRemote(cdpUrl: string): Promise<BrowserConnection> {
  const url = new URL(cdpUrl);
  const name = url.hostname.replace(/^\[|\]$/g, '');
  const ip = net.isIP(name) || name === 'localhost' ? name : (await dns.promises.lookup(name)).address;
  const host = `${net.isIPv6(ip) ? `[${ip}]` : ip}:${url.port || (url.protocol === 'https:' ? 443 : 80)}`;
  const res = await fetch(`${url.protocol}//${host}/json/version`, { signal: AbortSignal.timeout(10_000) });
  const info = (await res.json()) as { webSocketDebuggerUrl?: string };
  if (!info.webSocketDebuggerUrl) throw new CdpError('Die Debug-Schnittstelle des Browsers antwortet nicht wie erwartet.');
  const ws = new URL(info.webSocketDebuggerUrl);
  const cdp = await Cdp.connect(`${url.protocol === 'https:' ? 'wss' : 'ws'}://${host}${ws.pathname}`);
  return { cdp, close: async () => cdp.close() };
}

export async function connectBrowser(cfg: ServerBrowserConfig, proxyUrl: string): Promise<BrowserConnection> {
  try {
    return cfg.cdpUrl ? await connectRemote(cfg.cdpUrl) : await startLocal(cfg.executable!, proxyUrl);
  } catch (e) {
    if (e instanceof CdpError) throw e;
    throw new CdpError('Der Browser auf dem Server ist nicht erreichbar.');
  }
}
