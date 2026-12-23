/** Browser auf dem Server ohne Chromium: Freigabeliste und Ausgangs-Proxy, Konfiguration, Einstufung, Endpunkte, Rahmen */
import fs from 'node:fs';
import http from 'node:http';
import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { encodeEvent, encodeFrame, FrameDecoder, FRAME_IMAGE, FRAME_STATE } from '@bh/model-client';
import { resolveServerBrowser } from '../src/server-browser/config.js';
import { clickReason, criticalLabel, type ElementInfo, keyReason, urlReason } from '../src/server-browser/classify.js';
import { decide, isListed, makePolicy, parseAllow } from '../src/server-browser/policy.js';
import { EgressProxy } from '../src/server-browser/proxy.js';
import { parseInput } from '../src/server-browser/input.js';
import { clipboardKey } from '../src/server-browser/keys.js';
import { BASE, makeApp } from './helpers.js';

describe('Freigabeliste', () => {
  const policy = makePolicy(['intern.firma.de', '*.atlassian.net', 'wiki:8443', '10.0.0.5'], false);

  it('erlaubt ohne Port nur 80 und 443 und Unterdomains nur mit Stern', () => {
    expect(isListed(policy, 'intern.firma.de', 443)).toBe(true);
    expect(isListed(policy, 'Intern.Firma.de.', 80)).toBe(true);
    expect(isListed(policy, 'intern.firma.de', 8443)).toBe(false);
    expect(isListed(policy, 'x.intern.firma.de', 443)).toBe(false);
    expect(isListed(policy, 'a.atlassian.net', 443)).toBe(true);
    expect(isListed(policy, 'atlassian.net', 443)).toBe(false);
    expect(isListed(policy, 'boese-atlassian.net', 443)).toBe(false);
    expect(isListed(policy, 'wiki', 8443)).toBe(true);
    expect(isListed(policy, 'wiki', 443)).toBe(false);
    expect(decide(policy, 'example.com', 443)).toBeNull();
  });

  it('lässt bei offenem Internet nur öffentliche Adressen auf 80 und 443 dazu', () => {
    const open = makePolicy([], true);
    expect(decide(open, 'example.com', 443)).toBe('public');
    expect(decide(open, 'example.com', 22)).toBeNull();
    for (const ip of ['127.0.0.1', '10.1.2.3', '192.168.0.1', '169.254.169.254', '[::1]']) expect(decide(open, ip, 80), ip).toBeNull();
  });

  it('weist falsche Einträge ab', () => {
    for (const bad of ['http://intern', 'intern/pfad', 'intern:0', 'a b', '*']) expect(() => parseAllow(bad), bad).toThrow(/Freigabeliste/);
  });
});

describe('Ausgangs-Proxy', () => {
  let target: http.Server;
  let port = 0;
  const proxies: EgressProxy[] = [];

  beforeAll(async () => {
    target = http.createServer((_req, res) => res.end('angekommen'));
    await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
    port = (target.address() as net.AddressInfo).port;
  });
  afterAll(async () => {
    for (const p of proxies) await p.close();
    target.closeAllConnections();
    target.close();
  });

  const start = async (allow: string[], publicInternet = false, selfPorts: number[] = []) => {
    const p = new EgressProxy({ policy: makePolicy(allow, publicInternet), host: '127.0.0.1', port: 0, selfPorts });
    proxies.push(p);
    await p.listen();
    return p;
  };
  const get = (proxy: EgressProxy, url: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: url, agent: false }, (res) => {
          let body = '';
          res.on('data', (d) => (body += d));
          res.on('end', () => resolve({ status: res.statusCode!, body }));
        })
        .on('error', reject);
    });
  const connect = (proxy: EgressProxy, authority: string) =>
    new Promise<number>((resolve, reject) => {
      const req = http.request({ host: '127.0.0.1', port: proxy.port, method: 'CONNECT', path: authority, agent: false });
      req.on('connect', (res, socket) => {
        socket.destroy();
        resolve(res.statusCode!);
      });
      req.on('error', reject);
      req.end();
    });

  it('leitet Gelistetes weiter, auch auf private Adressen', async () => {
    const p = await start([`127.0.0.1:${port}`]);
    expect(await get(p, `http://127.0.0.1:${port}/`)).toEqual({ status: 200, body: 'angekommen' });
    expect(await connect(p, `127.0.0.1:${port}`)).toBe(200);
  });

  it('sperrt Nicht-Gelistetes und andere Ports mit kurzer deutscher Seite', async () => {
    const p = await start(['127.0.0.1']);
    const r = await get(p, `http://127.0.0.1:${port}/`);
    expect(r.status).toBe(403);
    expect(r.body).toContain('nicht freigegeben');
    expect(await connect(p, `127.0.0.1:${port}`)).toBe(403);
    expect((await get(p, `http://localhost:${port}/`)).status).toBe(403);
  });

  it('prüft Namen beim Verbindungsaufbau: was auf private Adressen zeigt, bleibt gesperrt', async () => {
    // Auch bei offenem Internet (nur 80/443): localhost ist ein öffentlich aussehender Name mit privater Adresse
    const p = await start([], true);
    expect((await get(p, 'http://localhost/')).status).toBe(403);
    expect(await connect(p, 'localhost:443')).toBe(403);
    expect((await get(p, 'http://169.254.169.254/latest')).status).toBe(403);
  });

  it('erreicht das Gateway selbst auch dann nicht, wenn die Adresse gelistet ist', async () => {
    const p = await start([`127.0.0.1:${port}`, `localhost:${port}`], false, [port]);
    expect((await get(p, `http://127.0.0.1:${port}/`)).status).toBe(403);
    expect((await get(p, `http://localhost:${port}/`)).status).toBe(403);
    expect(await connect(p, `localhost:${port}`)).toBe(403);
  });
});

describe('Ausgangs-Proxy gegen böswillige Server', () => {
  let evil: net.Server;
  let proxy: EgressProxy;
  let authority = '';
  let answer = '';
  const open = new Set<net.Socket>();

  beforeAll(async () => {
    evil = net.createServer((s) => {
      open.add(s);
      s.on('error', () => undefined);
      s.once('data', () => s.end(answer));
    });
    await new Promise<void>((r) => evil.listen(0, '127.0.0.1', r));
    authority = `127.0.0.1:${(evil.address() as net.AddressInfo).port}`;
    proxy = new EgressProxy({ policy: makePolicy([authority], false), host: '127.0.0.1', port: 0 });
    await proxy.listen();
  });
  afterAll(async () => {
    await proxy.close();
    for (const s of open) s.destroy();
    evil.close();
  });

  const get = () =>
    new Promise<string>((resolve) => {
      http
        .get({ host: '127.0.0.1', port: proxy.port, path: `http://${authority}/`, agent: false }, (res) => {
          res.resume();
          res.on('error', () => undefined);
          res.on('close', () => resolve(res.complete ? String(res.statusCode) : 'abgebrochen'));
        })
        .on('error', () => resolve('abgebrochen'));
    });
  const head = (status: string, extra = '') => `HTTP/1.1 ${status}\r\n${extra}Content-Length: 0\r\nConnection: close\r\n\r\n`;

  it('antwortet auf unbrauchbare Antworten mit 502 und läuft weiter', async () => {
    for (const bad of [
      head('000 x'),
      head('099 x'),
      head('101 Switching Protocols'),
      head('101 Switching Protocols', 'Upgrade: websocket\r\nConnection: Upgrade\r\n'),
      head('600 x'),
      head('999 x'),
      head('200 OK', 'X-A: a\u0001b\r\n'),
      head('200 OK', `X-Gross: ${'a'.repeat(100_000)}\r\n`),
      'Unsinn\r\n\r\n',
      '',
    ]) {
      answer = bad;
      expect(await get(), JSON.stringify(bad.slice(0, 60))).toBe('502');
    }
    answer = head('200 OK');
    expect(await get()).toBe('200');
  });

  it('bricht die Antwort ab, wenn der Server mittendrin aufhört', async () => {
    answer = 'HTTP/1.1 200 OK\r\nContent-Length: 100\r\nConnection: close\r\n\r\nhalb';
    expect(await get()).toBe('abgebrochen');
    answer = head('200 OK');
    expect(await get()).toBe('200');
  });

  it('übersteht Abbrüche mitten im CONNECT und lässt keine Verbindung zum Ziel offen', async () => {
    for (let i = 0; i < 20; i++) {
      const c = net.connect(proxy.port, '127.0.0.1');
      c.on('error', () => undefined);
      await new Promise<void>((r) => c.once('connect', () => r()));
      c.write(`CONNECT ${authority} HTTP/1.1\r\n\r\nx`);
      if (i % 2) c.resetAndDestroy();
      else setImmediate(() => c.destroy());
    }
    answer = head('200 OK');
    expect(await get()).toBe('200');
  });
});

describe('Tasten der Zwischenablage', () => {
  const op = (key: string, modifiers = 0, extra: { code?: string; keyCode?: number } = {}) => clipboardKey({ key, modifiers, ...extra });

  it('erkennt jede Schreibweise, auch nur am Tastencode', () => {
    for (const k of [op('v', 2), op('V', 10), op('v', 4), op('a', 2, { keyCode: 86 }), op('м', 2, { code: 'KeyV' }), op('Insert', 8), op('x', 8, { keyCode: 45 }), op('Paste'), op('Unidentified', 0, { code: 'Paste' })]) expect(k).toBe('paste');
    for (const k of [op('c', 2), op('Insert', 2), op('Copy')]) expect(k).toBe('copy');
    for (const k of [op('x', 2), op('Delete', 8), op('Cut')]) expect(k).toBe('cut');
  });

  it('lässt alles andere durch, auch AltGr-Zeichen und andere Belegungen', () => {
    // AltGr kommt ohne Strg an; Dvorak: auf der Taste „KeyV“ liegt ein k
    for (const k of [op('v'), op('@', 0, { code: 'KeyV' }), op('k', 2, { code: 'KeyV', keyCode: 75 }), op('a', 2), op('Delete'), op('Delete', 2), op('Insert'), op('Enter', 2)]) expect(k).toBeNull();
  });
});

describe('Seccomp-Profil des Browser-Containers', () => {
  it('sperrt AF_ALG und AF_VSOCK, andere Sockets nicht', () => {
    const profile = JSON.parse(fs.readFileSync(new URL('../../../deploy/browser/seccomp.json', import.meta.url), 'utf8'));
    const rules = profile.syscalls.filter((r: any) => r.names.includes('socket'));
    expect(rules.map((r: any) => [r.action, r.args[0].index, r.args[0].op, r.args[0].value, r.args[0].valueTwo])).toEqual([38, 40].map((family) => ['SCMP_ACT_ERRNO', 0, 'SCMP_CMP_MASKED_EQ', 0xffffffff, family]));
  });
});

describe('Konfiguration', () => {
  it('ist ohne Block aus', () => {
    expect(resolveServerBrowser(undefined, {})).toBeUndefined();
    expect(makeApp().config.serverBrowser).toBeUndefined();
  });

  it('nimmt Werte aus Datei und Umgebung', () => {
    const c = resolveServerBrowser({ executable: '/usr/bin/chromium', allow: ['intern'] }, { BH_BROWSER_CDP_URL: 'http://browser:9222/', BH_BROWSER_MAX_SESSIONS: '2' })!;
    expect(c).toMatchObject({ cdpUrl: 'http://browser:9222', allow: ['intern'], maxSessions: 2, idleMinutes: 15, publicInternet: false, proxyHost: '127.0.0.1' });
    expect(c.executable).toBeUndefined();
    expect(resolveServerBrowser(undefined, { BH_BROWSER_CDP_URL: 'http://b:1', BH_BROWSER_ALLOW: 'a, b:8443' })!.allow).toEqual(['a', 'b:8443']);
  });

  it('meldet Fehler verständlich', () => {
    expect(() => resolveServerBrowser({ executable: 'x' }, {})).toThrow(/Freigabeliste "allow" ist leer/);
    expect(() => resolveServerBrowser({ allow: ['a'] }, {})).toThrow(/cdpUrl/);
    expect(() => resolveServerBrowser({ executable: 'x', cdpUrl: 'http://a:1', allow: ['a'] }, {})).toThrow(/schließen sich aus/);
    expect(() => resolveServerBrowser({ cdpUrl: 'browser:9222', allow: ['a'] }, {})).toThrow(/Form/);
    expect(resolveServerBrowser({ executable: 'x', publicInternet: true }, {})!.publicInternet).toBe(true);
  });
});

const el = (patch: Partial<ElementInfo>): ElementInfo => {
  const name = patch.name ?? '';
  return { tag: 'button', role: 'button', type: '', name, labels: name ? [name] : [], inForm: false, search: false, submit: false, href: '', editable: null, multiline: false, secret: null, disabled: false, readOnly: false, dialog: null, ...patch };
};

describe('Was immer eine Rückfrage braucht', () => {
  it('erkennt Beschriftungen deutsch und englisch', () => {
    for (const s of ['Speichern', 'Veröffentlichen', 'Seite löschen', 'Absenden', 'Senden', 'Jetzt kaufen', 'Bestätigen', 'OK', 'Save', 'Publish', 'Delete page', 'Send', 'Submit', 'Buy now', 'Confirm', 'Genehmigen', 'Änderungen übernehmen']) {
      expect(criticalLabel([s]), s).toBe(s);
    }
    for (const s of ['Details', 'Bearbeiten', 'Weiter lesen', 'Suche', 'Menü öffnen', 'Nachrichtenübersicht', 'Jahresbericht']) expect(criticalLabel([s]), s).toBeNull();
  });

  it('fragt bei Submit-Knöpfen, unbeschrifteten Elementen und Bestätigungen in Dialogen', () => {
    expect(clickReason(el({ name: 'Weiter', submit: true }))).toContain('Formular');
    expect(clickReason(el({ name: 'Suchen', submit: true, search: true }))).toBeNull();
    expect(clickReason(el({ name: '' }))).toContain('keine Beschriftung');
    expect(clickReason(el({ name: 'Weiter', dialog: 'Freigabe' }))).toContain('Dialog');
    expect(clickReason(el({ name: 'Weiter' }))).toBeNull();
    expect(clickReason(el({ name: 'Details' }))).toBeNull();
    const button = (name: string, extra: Partial<ElementInfo> = {}) => clickReason(el({ role: 'button', name, labels: [name], ...extra }));
    for (const s of ['Anlegen', 'Ticket anlegen', 'Erstellen', 'Hinzufügen', 'Beantragen', 'Create', 'Add', 'Registrieren', 'Ausführen', 'Buchung auslösen', 'Eintragen', 'Zuweisen', 'Schließen', 'Exportieren', 'Starten', 'Urlaub einplanen', '🗑', '➤', '✔']) expect(button(s), s).toBeTruthy();
    for (const s of ['Details', 'Bearbeiten', 'Mehr anzeigen', 'Menü öffnen', 'Suchen', 'Filter', 'Abbrechen', 'Zurück', '15', '›', '×', '⋯', '+', 'Fett', 'Einstellungen', 'Datum wählen']) expect(button(s), s).toBeNull();
    expect(button('Schließen', { dialog: 'Hinweis' })).toBeNull();
    // Bei Verweisen führt dasselbe Wort meist nur zu einer Seite
    expect(clickReason(el({ role: 'link', name: 'Ticket anlegen', labels: ['Ticket anlegen'], href: 'http://x/neu' }))).toBeNull();
    expect(clickReason(el({ role: 'switch', name: 'Benachrichtigungen', labels: ['Benachrichtigungen'] }))).toBeTruthy();
    expect(clickReason(el({ name: 'Kommentar speichern unter', role: 'textbox', editable: 'plain' }))).toBeNull();
    expect(clickReason(el({ foreign: true }))).toContain('eingebettet');
  });

  it('fragt bei Enter, Speichern-Kürzeln und unbekannten Tasten', () => {
    const k = (key: string, ctrl = false) => ({ key, ctrl, alt: false, shift: false });
    const field = el({ role: 'textbox', editable: 'plain', inForm: true, name: 'Betreff' });
    expect(keyReason(k('Enter'), field)).toContain('Formular');
    expect(keyReason(k('Enter'), null)).toBeTruthy();
    expect(keyReason(k('Enter'), el({ editable: 'plain', search: true }))).toBeNull();
    expect(keyReason(k('Enter', true), field)).toBeTruthy();
    expect(keyReason(k('s', true), null)).toBeTruthy();
    expect(keyReason(k('a', true), null)).toBeNull();
    expect(keyReason(k('Escape'), null)).toBeNull();
    expect(keyReason(k('Delete'), null)).toBeTruthy();
    expect(keyReason({ ...k('ArrowLeft'), alt: true }, null)).toBeNull();
    expect(keyReason({ ...k('F4'), alt: true }, null)).toBeTruthy();
    expect(keyReason(k('e'), null)).toBeTruthy();
    expect(keyReason(k(' '), el({ name: 'Löschen' }))).toBeTruthy();
  });

  it('erkennt Adressen, deren Aufruf etwas auslöst', () => {
    expect(urlReason(new URL('http://intern/tickets?action=delete&id=1'))).toBeTruthy();
    expect(urlReason(new URL('http://intern/logout'))).toBeTruthy();
    expect(urlReason(new URL('http://intern/sendungen/42'))).toBeNull();
  });
});

describe('Eingaben vom Client', () => {
  it('nimmt nur bekannte, begrenzte Ereignisse an', () => {
    for (const bad of [{ type: 'eval', expression: '1' }, { type: 'cdp', method: 'Runtime.evaluate' }, { type: 'mouse', action: 'down', x: 'a', y: 1 }, { type: 'navigate', url: 'javascript:alert(1)' }, { type: 'navigate', url: 'data:text/html,x' }, { type: 'navigate', url: 'view-source:http://a' }]) {
      expect(() => parseInput(bad as any), JSON.stringify(bad)).toThrow();
    }
  });
});

describe('Endpunkte', () => {
  const headers = (n: string) => ({ Authorization: `Bearer token-${n}-1234567890`, 'Content-Type': 'application/json' });
  const tokens = ['anna', 'ben'].map((n) => ({ name: n, token: `token-${n}-1234567890` }));

  it('gibt es ohne Konfiguration nicht', async () => {
    const { app } = makeApp({ serviceTokens: tokens });
    const res = await app.request(`${BASE}/api/browser/session`, { method: 'POST', headers: headers('anna'), body: '{}' });
    expect(res.status).toBe(404);
    const cfg = (await (await app.request(`${BASE}/api/config`, { headers: headers('anna') })).json()) as any;
    expect(cfg.features.serverBrowser).toBe(false);
  });

  it('verlangen eine Anmeldung und kennen fremde oder erfundene Sitzungen nicht', async () => {
    const { app, close } = makeApp({ serviceTokens: tokens, serverBrowser: { cdpUrl: 'http://127.0.0.1:1', allow: ['intern'] } });
    expect((await app.request(`${BASE}/api/browser/session`, { headers: { Authorization: 'Bearer falsch' } })).status).toBe(401);
    for (const [method, path] of [['GET', '/session/erfunden/stream'], ['POST', '/session/erfunden/input'], ['DELETE', '/session/erfunden']] as const) {
      const res = await app.request(`${BASE}/api/browser${path}`, { method, headers: headers('ben'), ...(method === 'POST' ? { body: '{"events":[]}' } : {}) });
      expect(res.status, path).toBe(404);
    }
    // Kein Browser erreichbar: verständliche Meldung ohne Einzelheiten
    const res = await app.request(`${BASE}/api/browser/session`, { method: 'POST', headers: headers('anna'), body: '{}' });
    expect(res.status).toBeGreaterThanOrEqual(500);
    expect(await res.text()).not.toContain('127.0.0.1');
    await close();
  });
});

describe('Rahmenformat', () => {
  it('lässt sich aus beliebigen Stücken wieder zusammensetzen', () => {
    const image = new Uint8Array(70_000).map((_, i) => i % 251);
    const all = Buffer.concat([encodeEvent({ type: 'hint', text: 'Grüße' }), encodeFrame(FRAME_IMAGE, image)]);
    const decoder = new FrameDecoder();
    const frames = [];
    for (let i = 0; i < all.length; i += 999) frames.push(...decoder.push(all.subarray(i, i + 999)));
    expect(frames.map((f) => f.kind)).toEqual([FRAME_STATE, FRAME_IMAGE]);
    expect(JSON.parse(new TextDecoder().decode(frames[0]!.payload))).toEqual({ type: 'hint', text: 'Grüße' });
    expect(Buffer.from(frames[1]!.payload).equals(Buffer.from(image))).toBe(true);
  });
});
