import { jwtVerify, SignJWT } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { sealToken } from '../src/auth.js';
import { PLUGIN_GUID, PLUGIN_JS } from '../src/office-plugin.js';
import { BASE, makeApp } from './helpers.js';

const SECRET = 'geheim-'.repeat(6);
const SESSION = 'x'.repeat(40);
const key = new TextEncoder().encode(SECRET);
const EDITOR = { url: 'https://office.example.test/editor', internalUrl: 'http://office.intern', gatewayUrl: 'http://gateway.intern/', secret: SECRET };
const RAW = { auth: { mode: 'oidc', issuer: 'https://idp.example.test', clientId: 'harness' }, officeEditor: EDITOR };

const cookie = (id: string) => ({ Cookie: `bh_session=${sealToken(SESSION, { user: { id, name: `Person ${id}`, roles: [] }, exp: Date.now() + 3_600_000 })}` });
const sign = (payload: Record<string, unknown>, secret = key, exp: string | number = '5m') => new SignJWT(payload).setProtectedHeader({ alg: 'HS256' }).setExpirationTime(exp).sign(secret);
const bearer = (t: string) => ({ Authorization: `Bearer ${t}` });

interface Command {
  c: string;
  key: string;
  userdata: string;
  token: string;
}

/** Nachgebauter Dokumentenserver: merkt sich alle Abrufe; je Test lässt sich das Verhalten beim Speichern setzen */
function setup(raw: Record<string, any> = {}) {
  const urls: string[] = [];
  const server = {
    onSave: async (_cmd: Command): Promise<number> => 4,
    download: (): Response => new Response(new Uint8Array([9, 8, 7])),
  };
  const fetchStub = (async (u: any, init?: any) => {
    const url = String(u);
    urls.push(url);
    if (new URL(url).pathname.endsWith('/command')) return Response.json({ error: await server.onSave(JSON.parse(init.body)) });
    return server.download();
  }) as typeof fetch;
  const { app, config } = makeApp({ ...RAW, ...raw }, { fetch: fetchStub });

  const create = (name: string, user = 'anna', body: Uint8Array = new Uint8Array([1, 2, 3]), query = '', headers: Record<string, string> = {}) =>
    app.request(`${BASE}/api/office-editor?name=${encodeURIComponent(name)}${query}`, { method: 'POST', headers: { ...cookie(user), ...headers }, body: body as Uint8Array<ArrayBuffer> });
  const open = async (name = 'brief.docx', user = 'anna') => {
    const res = await create(name, user);
    expect(res.status).toBe(200);
    const s = (await res.json()) as { id: string; script: string; config: any };
    return s;
  };
  const save = (id: string, user = 'anna') => app.request(`${BASE}/api/office-editor/${id}/save`, { method: 'POST', headers: cookie(user) });
  const callback = async (id: string, body: Record<string, unknown>, token?: string) =>
    app.request(`${BASE}/office-editor/callback/${id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...bearer(token ?? (await sign({ payload: body }))) }, body: JSON.stringify(body) });
  const file = (id: string, headers: Record<string, string> = {}) => app.request(`${BASE}/office-editor/files/${id}`, { headers });
  const fileToken = (id: string) => sign({ payload: { url: `http://gateway.intern/office-editor/files/${id}` } });
  return { app, config, urls, server, create, open, save, callback, file, fileToken };
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('Office-Editor: Sitzungen', () => {
  it('verlangt eine Anmeldung zum Anlegen, Speichern und Schließen', async () => {
    const m = setup();
    const { id } = await m.open();
    expect((await m.app.request(`${BASE}/api/office-editor?name=a.docx`, { method: 'POST', body: 'x' })).status).toBe(401);
    expect((await m.app.request(`${BASE}/api/office-editor/${id}/save`, { method: 'POST' })).status).toBe(401);
    expect((await m.app.request(`${BASE}/api/office-editor/${id}`, { method: 'DELETE' })).status).toBe(401);
    expect(m.urls).toEqual([]);
  });

  it('liefert Einstellungen mit gültigem HS256-Token und passendem Dokumenttyp', async () => {
    const m = setup();
    for (const [name, documentType] of [['Ordner/Brief.DOCX', 'word'], ['zahlen.xlsx', 'cell'], ['folien.pptx', 'slide']] as const) {
      const s = await m.open(name);
      const { token, ...config } = s.config;
      const { payload, protectedHeader } = await jwtVerify(token, key);
      expect(protectedHeader.alg).toBe('HS256');
      expect(payload).toMatchObject(config);
      expect(payload.exp).toBeGreaterThan(Date.now() / 1000);
      expect(config.documentType).toBe(documentType);
      expect(config.document.title).toBe(name.split('/').pop());
      expect(config.document.fileType).toBe(name.split('.').pop()!.toLowerCase());
      expect(config.document.url).toBe(`http://gateway.intern/office-editor/files/${s.id}`);
      expect(config.editorConfig.callbackUrl).toBe(`http://gateway.intern/office-editor/callback/${s.id}`);
      expect(config.editorConfig.user.name).toBe('Person anna');
      expect(s.script).toBe('https://office.example.test/editor/web-apps/apps/api/documents/api.js');
      expect(JSON.stringify(s)).not.toContain(SECRET);
    }
  });

  it('übernimmt Ursprung der Web-App und Darstellung in die Einstellungen', async () => {
    const m = setup({ cors: { origins: ['http://localhost:5180'] } });
    const res = await m.create('a.docx', 'anna', undefined, '&dark=1&compact=1', { Origin: 'http://localhost:5180' });
    const { config } = (await res.json()) as any;
    expect(config.editorConfig.plugins).toEqual({ autostart: [PLUGIN_GUID], pluginsData: ['http://localhost:5180/office-editor/plugin/config.json'] });
    expect(config.editorConfig.customization).toMatchObject({ uiTheme: 'theme-night', compactToolbar: true });
  });

  it('nimmt nur docx, xlsx und pptx mit Inhalt und begrenzter Größe an', async () => {
    const m = setup({ limits: { fileBodyBytes: 10 } });
    for (const name of ['a.pdf', 'a.docm', 'a.doc', 'ohne', '', 'a.docx.exe']) expect((await m.create(name)).status, name).toBe(400);
    expect((await m.create('a.docx', 'anna', new Uint8Array())).status).toBe(400);
    expect((await m.create('a.docx', 'anna', new Uint8Array(100))).status).toBe(413);
  });

  it('hält höchstens sechs Sitzungen je Person, die älteste fällt heraus', async () => {
    const m = setup();
    const other = await m.open('fremd.docx', 'ben');
    const ids: string[] = [];
    for (let i = 0; i < 7; i++) ids.push((await m.open()).id);
    expect((await m.save(ids[0]!)).status).toBe(404);
    for (const id of ids.slice(1)) expect((await m.save(id)).status).toBe(204);
    expect((await m.save(other.id, 'ben')).status).toBe(204);
  });

  it('verwirft Sitzungen nach zwölf Stunden', async () => {
    const m = setup();
    const { id } = await m.open();
    const later = Date.now() + 13 * 3600_000;
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(later);
    await m.create('neu.docx', 'ben');
    const res = await m.file(id, bearer(await m.fileToken(id)));
    expect(res.status).toBe(403);
  });

  it('andere Personen können eine Sitzung weder speichern noch schließen', async () => {
    const m = setup();
    const { id } = await m.open();
    expect((await m.save(id, 'ben')).status).toBe(404);
    expect(m.urls).toEqual([]);
    expect((await m.app.request(`${BASE}/api/office-editor/${id}`, { method: 'DELETE', headers: cookie('ben') })).status).toBe(204);
    expect((await m.save(id)).status).toBe(204);
    expect((await m.app.request(`${BASE}/api/office-editor/${id}`, { method: 'DELETE', headers: cookie('anna') })).status).toBe(204);
    expect((await m.save(id)).status).toBe(404);
  });
});

describe('Office-Editor: Dateiabruf', () => {
  it('gibt die Datei nur mit passendem, gültigem Token heraus', async () => {
    const m = setup();
    const a = await m.open();
    const b = await m.open('b.docx');
    const url = `http://gateway.intern/office-editor/files/${a.id}`;

    expect((await m.file(a.id)).status).toBe(403);
    expect((await m.file(a.id, bearer('kein.token.hier'))).status).toBe(403);
    expect((await m.file(a.id, bearer(await sign({ payload: { url } }, new TextEncoder().encode('falsch-'.repeat(6)))))).status).toBe(403);
    expect((await m.file(a.id, bearer(await sign({ payload: { url } }, key, Math.floor(Date.now() / 1000) - 60)))).status).toBe(403);
    const none = `${Buffer.from('{"alg":"none"}').toString('base64url')}.${Buffer.from(JSON.stringify({ url })).toString('base64url')}.`;
    expect((await m.file(a.id, bearer(none))).status).toBe(403);
    // Token einer anderen Sitzung und das an den Browser ausgegebene Einstellungs-Token
    expect((await m.file(a.id, bearer(await m.fileToken(b.id)))).status).toBe(403);
    expect((await m.file(a.id, bearer(a.config.token))).status).toBe(403);
    expect((await m.file('gibt-es-nicht', bearer(await m.fileToken('gibt-es-nicht')))).status).toBe(403);

    const ok = await m.file(a.id, bearer(await m.fileToken(a.id)));
    expect(ok.status).toBe(200);
    expect(ok.headers.get('cache-control')).toBe('no-store');
    expect([...new Uint8Array(await ok.arrayBuffer())]).toEqual([1, 2, 3]);
  });

  it('gibt die Datei eine Minute nach dem Abholen nicht mehr heraus', async () => {
    const m = setup();
    const { id } = await m.open();
    const headers = bearer(await m.fileToken(id));
    vi.useFakeTimers({ toFake: ['setTimeout'] });
    expect((await m.file(id, headers)).status).toBe(200);
    vi.advanceTimersByTime(61_000);
    expect((await m.file(id, headers)).status).toBe(403);
  });
});

describe('Office-Editor: Speichern', () => {
  it('stößt das Speichern signiert an und holt die Fassung nur auf dem internen Weg', async () => {
    const m = setup();
    const { id } = await m.open();
    let sent: Command | undefined;
    m.server.onSave = async (cmd) => {
      sent = cmd;
      // Die Adresse in der Rückmeldung zeigt anderswohin; benutzt werden darf nur Pfad und Abfrage
      const res = await m.callback(id, { status: 6, key: cmd.key, userdata: cmd.userdata, url: 'http://angreifer.example.test/editor/cache/files/x/output.docx?md5=abc&expires=1' });
      expect(await res.json()).toEqual({ error: 0 });
      return 0;
    };
    const res = await m.save(id);
    expect(res.status).toBe(200);
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([9, 8, 7]);
    expect(sent).toMatchObject({ c: 'forcesave', key: `bh-${id}` });
    expect((await jwtVerify(sent!.token, key)).payload).toMatchObject({ c: 'forcesave', key: `bh-${id}`, userdata: sent!.userdata });
    expect(m.urls).toEqual([`http://office.intern/command?shardkey=bh-${id}`, 'http://office.intern/cache/files/x/output.docx?md5=abc&expires=1']);
  });

  it('nimmt auch den Abschluss-Status 2 an', async () => {
    const m = setup();
    const { id } = await m.open();
    m.server.onSave = async (cmd) => {
      await m.callback(id, { status: 2, key: cmd.key, userdata: cmd.userdata, url: 'https://office.example.test/editor/cache/a' });
      return 0;
    };
    expect((await m.save(id)).status).toBe(200);
    expect(m.urls[1]).toBe('http://office.intern/cache/a');
  });

  it('meldet 204 ohne Änderungen und bei noch nicht offenem Dokument', async () => {
    const m = setup();
    const { id } = await m.open();
    for (const code of [4, 1]) {
      m.server.onSave = async () => code;
      const res = await m.save(id);
      expect(res.status).toBe(204);
    }
  });

  it('meldet Fehler des Editors, beim Abholen, beim Schließen und bei fehlender Verbindung', async () => {
    const m = setup();
    const { id } = await m.open();
    const message = async (res: Response) => {
      expect(res.status).toBe(502);
      return ((await res.json()) as any).error.message as string;
    };
    m.server.onSave = async () => 6;
    expect(await message(await m.save(id))).toContain('Fehler 6');

    const report = (status: number, url?: string) => async (cmd: Command) => {
      await m.callback(id, { status, key: cmd.key, userdata: cmd.userdata, ...(url ? { url } : {}) });
      return 0;
    };
    m.server.onSave = report(7);
    expect(await message(await m.save(id))).toContain('nicht speichern');
    m.server.onSave = report(6, 'https://office.example.test/editor/cache/a');
    m.server.download = () => new Response('weg', { status: 404 });
    expect(await message(await m.save(id))).toContain('404');

    m.server.onSave = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await message(await m.save(id))).toBe('Der Office-Editor ist nicht erreichbar.');

    m.server.onSave = async () => {
      await m.app.request(`${BASE}/api/office-editor/${id}`, { method: 'DELETE', headers: cookie('anna') });
      return 0;
    };
    expect(await message(await m.save(id))).toContain('beendet');
  });

  it('prüft die Signatur der Rückmeldung und ordnet nur die eigene Sitzung zu', async () => {
    const m = setup();
    const a = await m.open();
    const b = await m.open('b.docx');
    m.server.onSave = async (cmd) => {
      const good = { status: 6, key: cmd.key, userdata: cmd.userdata, url: 'https://office.example.test/editor/cache/a' };
      const post = (headers: Record<string, string>) =>
        m.app.request(`${BASE}/office-editor/callback/${a.id}`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(good) });
      expect((await post({})).status).toBe(403);
      expect((await post(bearer(await sign({ payload: good }, new TextEncoder().encode('falsch-'.repeat(6)))))).status).toBe(403);
      // Schlüssel einer anderen Sitzung, unbekannte Sitzung, unbekannte Speicheranfrage, Einstellungs-Token aus dem Browser
      expect((await m.callback(a.id, { ...good, key: `bh-${b.id}` })).status).toBe(200);
      expect((await m.callback(b.id, good)).status).toBe(200);
      expect((await m.callback('gibt-es-nicht', good)).status).toBe(200);
      expect((await m.callback(a.id, { ...good, userdata: 'fremd' })).status).toBe(200);
      expect((await m.callback(a.id, good, a.config.token)).status).toBe(200);
      expect(m.urls.filter((u) => u.includes('/cache/'))).toEqual([]);
      await m.callback(a.id, good);
      return 0;
    };
    expect((await m.save(a.id)).status).toBe(200);
    expect(m.urls.filter((u) => u.includes('/cache/'))).toHaveLength(1);
  });

  // FEHLER in office-editor.ts (callback): Bei Adressen ohne „//“ beginnt pathname nicht mit „/“; angehängt an internalUrl
  // ändert das den Rechnernamen. Setzt eine gültige Signatur voraus.
  it('verlässt den internen Rechner auch bei einer ungewöhnlichen Adresse nicht', async () => {
    const m = setup();
    const { id } = await m.open();
    m.server.onSave = async (cmd) => {
      await m.callback(id, { status: 6, key: cmd.key, userdata: cmd.userdata, url: 'x:@angreifer.example.test/a.docx' });
      return 0;
    };
    await m.save(id);
    expect(m.urls.map((u) => new URL(u).hostname).filter((h) => h !== 'office.intern')).toEqual([]);
  });
});

describe('Office-Editor: Konfiguration und Richtlinie', () => {
  const csp = async (app: ReturnType<typeof makeApp>['app'], path = '/healthz') => (await app.request(`${BASE}${path}`)).headers.get('content-security-policy')!;

  it('ist ohne Einstellung abgeschaltet', async () => {
    const m = makeApp();
    expect(m.config.officeEditor).toBeUndefined();
    expect((await m.app.request(`${BASE}/api/office-editor?name=a.docx`, { method: 'POST', body: 'x' })).status).toBe(404);
    expect((await m.app.request(`${BASE}/office-editor/plugin/plugin.js`)).status).toBe(404);
    expect((await m.app.request(`${BASE}/office-editor/files/x`, { headers: bearer(await sign({ url: '/files/x' })) })).status).toBe(403);
    expect((await m.app.request(`${BASE}/office-editor/callback/x`, { method: 'POST', headers: bearer(await sign({})), body: '{}' })).status).toBe(403);
    expect(((await (await m.app.request(`${BASE}/api/config`)).json()) as any).features.officeEditor).toBe(false);
    expect(await csp(m.app)).toContain("frame-src 'self' blob:;");
    expect(await csp(m.app)).not.toContain('office.example.test');
  });

  it('erlaubt den Editor in der Richtlinie nur mit seinem Ursprung', async () => {
    const m = setup();
    expect(((await (await m.app.request(`${BASE}/api/config`, { headers: cookie('anna') })).json()) as any).features.officeEditor).toBe(true);
    const main = await csp(m.app);
    expect(main).toContain("script-src 'self' 'wasm-unsafe-eval' https://office.example.test;");
    expect(main).toContain("frame-src 'self' blob: https://office.example.test;");
    expect(main).toContain("connect-src 'self';");
    expect(main).not.toContain('office.example.test/editor');
    expect(main).not.toContain('office.intern');
    // Das Office-Add-in bettet den Editor nicht ein
    expect(await csp(m.app, '/office/')).not.toContain('office.example.test');
  });

  it('verlangt ein ausreichend langes Geheimnis', () => {
    expect(() => makeApp({ officeEditor: { url: 'http://office', secret: 'kurz' } })).toThrow(/32 Zeichen/);
    expect(() => makeApp({ officeEditor: { url: 'http://office' } })).toThrow(/BH_OFFICE_JWT_SECRET/);
  });

  it('nimmt Vorgaben aus Umgebung und öffentlicher Adresse', () => {
    expect(makeApp({ publicUrl: 'https://ki.example.test/', officeEditor: { url: 'http://office/', secret: SECRET } }).config.officeEditor).toEqual({
      url: 'http://office',
      internalUrl: 'http://office',
      gatewayUrl: 'https://ki.example.test',
      secret: SECRET,
    });
    const env = { BH_OFFICE_URL: 'http://a/', BH_OFFICE_JWT_SECRET: SECRET, BH_OFFICE_INTERNAL_URL: 'http://b/', BH_OFFICE_GATEWAY_URL: 'http://c/' };
    expect(makeApp({ __env: env }).config.officeEditor).toEqual({ url: 'http://a', internalUrl: 'http://b', gatewayUrl: 'http://c', secret: SECRET });
  });
});

describe('Office-Editor: Plugin', () => {
  it('wird für den Ursprung des Editors ausgeliefert', async () => {
    const m = setup();
    for (const [name, type] of [['config.json', 'application/json'], ['index.html', 'text/html'], ['plugin.js', 'text/javascript']] as const) {
      const res = await m.app.request(`${BASE}/office-editor/plugin/${name}`);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toBe(`${type}; charset=utf-8`);
      expect(res.headers.get('access-control-allow-origin')).toBe('https://office.example.test');
      expect(res.headers.get('x-frame-options')).toBeNull();
      expect(res.headers.get('content-security-policy')).toContain("script-src 'self';");
      expect(res.headers.get('content-security-policy')).toContain("frame-ancestors 'self' https://office.example.test");
    }
    expect(((await (await m.app.request(`${BASE}/office-editor/plugin/config.json`)).json()) as any).guid).toBe(PLUGIN_GUID);
  });

  it('nimmt Befehle nur vom obersten Fenster mit dem Ursprung der App an', () => {
    const ORIGIN = 'https://ki.example.test';
    const toEditor: any[] = [];
    const toApp: [any, string][] = [];
    const listeners: Record<string, (e?: any) => void> = {};
    const parent = { postMessage: (m: string) => toEditor.push(JSON.parse(m)) };
    const top = { postMessage: (m: any, origin: string) => toApp.push([m, origin]) };
    new Function('parent', 'top', 'location', 'addEventListener', PLUGIN_JS)(parent, top, { origin: ORIGIN }, (n: string, fn: any) => (listeners[n] = fn));
    const message = (source: unknown, origin: string, data: unknown) => listeners.message!({ source, origin, data });
    const editor = (data: Record<string, unknown>) => message(parent, 'https://office.example.test', JSON.stringify({ guid: PLUGIN_GUID, ...data }));
    const command = (id: number) => ({ bhOffice: true, id, code: `return ${id}` });
    const commands = () => toEditor.filter((m) => m.type === 'command').map((m) => m.data);

    listeners.load!();
    editor({ type: 'init', data: 'nicht ausführen' });
    expect(toApp).toEqual([[{ bhOffice: true, ready: true }, ORIGIN]]);
    expect(commands()).toEqual([]);

    message(top, 'https://angreifer.example.test', command(1));
    message({}, ORIGIN, command(2));
    message(top, ORIGIN, { id: 3, code: 'return 3' });
    message(parent, ORIGIN, command(4));
    expect(commands()).toEqual([]);

    message(top, ORIGIN, command(5));
    message(top, ORIGIN, command(6));
    expect(commands()).toEqual(['return 5']);
    // Antwort eines anderen Plugins zählt nicht
    message(parent, '', JSON.stringify({ guid: 'asc.{fremd}', type: 'onCommandCallback', commandReturnData: 'x' }));
    editor({ type: 'onCommandCallback', commandReturnData: 'fünf' });
    expect(toApp.at(-1)).toEqual([{ bhOffice: true, id: 5, result: 'fünf' }, ORIGIN]);
    expect(commands()).toEqual(['return 5', 'return 6']);
  });
});

describe('Office-Editor: als PDF speichern', () => {
  const pdf = (app: any, name = 'brief.docx', user = 'anna', body = new Uint8Array([1, 2, 3])) =>
    app.request(`${BASE}/api/office-editor/pdf?name=${encodeURIComponent(name)}`, { method: 'POST', headers: cookie(user), body });

  /** Nachgebauter Umwandler: holt die Datei wie der echte signiert beim Gateway ab */
  function converter(answer: Record<string, unknown> = { fileUrl: 'https://office.example.test/editor/cache/files/x/output.pdf?md5=1', endConvert: true }) {
    const seen: { url: string; order?: any; file?: number[]; unsigned?: number }[] = [];
    const { app } = makeApp(RAW, {
      fetch: (async (u: any, init?: any) => {
        const url = String(u);
        const entry: (typeof seen)[number] = { url };
        seen.push(entry);
        if (!new URL(url).pathname.endsWith('/converter')) return new Response(new Uint8Array([37, 80, 68, 70]));
        entry.order = JSON.parse(init.body);
        const path = new URL(entry.order.url).pathname;
        entry.unsigned = (await app.request(`${BASE}${path}`)).status;
        entry.file = [...new Uint8Array(await (await app.request(`${BASE}${path}`, { headers: bearer(await sign({ payload: { url: entry.order.url } })) })).arrayBuffer())];
        return Response.json(answer);
      }) as typeof fetch,
    });
    return { app, seen };
  }

  it('wandelt um, holt das Ergebnis nur auf dem internen Weg und hält danach nichts mehr bereit', async () => {
    const { app, seen } = converter();
    const res = await pdf(app);
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toBe('application/pdf');
    expect([...new Uint8Array(await res.arrayBuffer())]).toEqual([37, 80, 68, 70]);
    expect(seen[0]).toMatchObject({ file: [1, 2, 3], unsigned: 403, order: { filetype: 'docx', outputtype: 'pdf' } });
    const { token, ...order } = seen[0]!.order;
    expect((await jwtVerify(token, key)).payload).toMatchObject(order);
    // Der Dateiname bleibt im Haus
    expect(JSON.stringify(seen)).not.toContain('brief');
    expect(seen[1]!.url).toBe('http://office.intern/cache/files/x/output.pdf?md5=1');
    const later = await app.request(`${BASE}${new URL(order.url).pathname}`, { headers: bearer(await sign({ payload: { url: order.url } })) });
    expect(later.status).toBe(403);
  });

  it('lehnt andere Dateien ab und erklärt Fehler', async () => {
    const { app } = converter({ error: -5 });
    expect((await pdf(app, 'liste.csv')).status).toBe(400);
    expect((await app.request(`${BASE}/api/office-editor/pdf?name=a.docx`, { method: 'POST', body: new Uint8Array([1]) })).status).toBe(401);
    const locked = await pdf(app);
    expect(locked.status).toBe(502);
    expect(await locked.text()).toContain('Kennwort');
  });
});
