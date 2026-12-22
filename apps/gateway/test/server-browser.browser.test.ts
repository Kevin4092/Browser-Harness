/**
 * Der Browser auf dem Server mit echtem Chromium gegen kleine Testseiten auf diesem Rechner.
 * Chromium: BH_TEST_CHROMIUM oder an den üblichen Orten; ohne wird übersprungen.
 */
import dgram from 'node:dgram';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type BrowserEvent, FrameDecoder, FRAME_IMAGE, FRAME_STATE } from '@bh/model-client';
import { BASE, makeApp } from './helpers.js';

function findChromium(): string | undefined {
  if (process.env.BH_TEST_CHROMIUM) return process.env.BH_TEST_CHROMIUM;
  const cache = path.join(os.homedir(), '.cache', 'ms-playwright');
  const fromCache = fs.existsSync(cache)
    ? fs
        .readdirSync(cache)
        .filter((d) => /^chromium-\d+$/.test(d))
        .sort()
        .reverse()
        .map((d) => path.join(cache, d, 'chrome-linux64', 'chrome'))
    : [];
  return [...fromCache, '/usr/bin/chromium', '/usr/bin/chromium-browser', '/usr/bin/google-chrome'].find((p) => fs.existsSync(p));
}
const CHROMIUM = findChromium();

const page = (body: string, head = '') => `<!doctype html><html lang="de"><meta charset="utf-8"><title>Testseite</title>${head}<body>${body}</body></html>`;

/** Editor mit eigener Einfüge-Behandlung (wie ProseMirror, TinyMCE, CKEditor) */
const PASTE_HANDLER = `
  const ed = document.querySelector('[contenteditable]');
  ed.addEventListener('paste', (e) => {
    e.preventDefault();
    window.pasted = (window.pasted || 0) + 1;
    const tmp = document.createElement('div');
    tmp.innerHTML = e.clipboardData.getData('text/html') || e.clipboardData.getData('text/plain');
    const sel = getSelection();
    const range = sel.getRangeAt(0);
    range.deleteContents();
    const frag = document.createDocumentFragment();
    while (tmp.firstChild) frag.append(tmp.firstChild);
    range.insertNode(frag);
    ed.setAttribute('data-eigene', '1');
  });`;

const PAGES: Record<string, (other: string) => string> = {
  '/login': () => page(`<h1>Anmeldung</h1><p>GEHEIMTEXT</p><form><label>Name <input name="u" value="mira"></label><label>Passwort <input type="password" value="hunter2"></label><button>Anmelden</button></form>`),
  '/karte': () => page(`<h1>Zahlung</h1><label>Kartennummer <input autocomplete="cc-number" value="4111111111111111"></label><label>Name <input value="Mira"></label>`),
  '/app': () =>
    page(`<h1>Ticket 42</h1>
      <table><tr><th>Feld</th><th>Wert</th></tr><tr><td>Status</td><td id="status">offen</td></tr><tr><td>Prio</td><td>hoch</td></tr></table>
      <button type="button" onclick="document.getElementById('out').textContent='Details sichtbar'">Details</button>
      <button type="button" onclick="document.getElementById('status').textContent='gespeichert'">Speichern</button>
      <button type="button" onclick="document.getElementById('out').textContent = confirm('Wirklich löschen?') ? 'gelöscht' : 'behalten'">Löschen</button>
      <button type="button" id="um" onclick="">Harmlos</button>
      <p id="out"></p>
      <form action="/abgeschickt"><label>Betreff <input name="betreff"></label>
      <label>Kategorie <select name="k"><option>Netzwerk</option><option>Drucker</option></select></label>
      <label><input type="checkbox" name="dringend"> Dringend</label>
      <label><input type="radio" name="ort" value="a"> Büro</label><label><input type="radio" name="ort" value="b"> Zuhause</label>
      <label>Fällig <input type="date" name="faellig"></label>
      <button>Weiter</button></form>
      <a href="/anderes">Andere Seite</a>`),
  '/anderes': () => page(`<h1>Andere Seite</h1><p>angekommen</p>`),
  '/abgeschickt': () => page(`<h1>Abgeschickt</h1>`),
  '/widgets': () =>
    page(`<h1>Verwaltung</h1>
      <div role="combobox" tabindex="0" aria-label="Abteilung" aria-expanded="false" id="combo" style="cursor:pointer;border:1px solid">bitte wählen</div>
      <ul role="listbox" id="list" hidden><li role="option">Einkauf</li><li role="option">Vertrieb</li></ul>
      <button type="button" id="auf">Mehr anzeigen</button>
      <div role="dialog" aria-label="Einstellungen" id="dlg" hidden style="position:fixed;inset:0;background:#fff"><p>Dialoginhalt</p><button type="button" id="zu">Schließen</button></div>
      <button type="button" id="neu">Neu aufbauen</button>
      <div id="spa"><button type="button">Eintrag A</button></div>
      <div id="liste" style="height:100px;overflow:auto" tabindex="0" aria-label="Protokoll"></div>
      <script>
        combo.onclick = () => { list.hidden = false; combo.setAttribute('aria-expanded','true'); };
        for (const o of list.children) o.onclick = () => { combo.textContent = o.textContent; list.hidden = true; };
        auf.onclick = () => dlg.hidden = false;
        zu.onclick = () => dlg.hidden = true;
        neu.onclick = () => { history.pushState({}, '', '/widgets?neu'); spa.innerHTML = '<button type="button">Eintrag B</button>'; };
        let n = 0; const more = () => { for (let i = 0; i < 10; i++) { const d = document.createElement('div'); d.textContent = 'Zeile ' + ++n; liste.append(d); } };
        more(); liste.onscroll = () => { if (liste.scrollTop + liste.clientHeight >= liste.scrollHeight - 5 && n < 30) more(); };
      </script>`),
  '/editor': () => page(`<h1>Wiki</h1><div contenteditable="true" aria-label="Seiteninhalt" style="border:1px solid;min-height:100px"><p>Bestehend</p></div><script>${PASTE_HANDLER}</script>`),
  '/schlicht': () => page(`<div contenteditable="true" aria-label="Notiz" style="border:1px solid;min-height:100px"></div><textarea aria-label="Kommentar"></textarea>`),
  '/tiny': () => page(`<h1>Seite bearbeiten</h1><iframe src="/tiny-inhalt" title="Editor" style="width:600px;height:300px"></iframe>`),
  '/tiny-inhalt': () => `<!doctype html><meta charset="utf-8"><body contenteditable="true"><p><br></p><script>${PASTE_HANDLER}</script></body>`,
  '/suche': () =>
    page(`<form method="post" action="/abgeschickt"><input type="search" name="q" aria-label="Kunde suchen"><input name="k" aria-label="Kommentar"><button>Los</button></form>
      <form action="/anderes"><input type="search" name="s" aria-label="Volltext"><button>Finden</button></form>
      <label>API-Schlüssel <input value="abc-geheim-123"></label><label>PIN <input value="8642"></label><label>Pinnwand <input value="Notiz"></label>`),
  '/tausch': () =>
    page(`<div style="position:relative;height:60px"><button type="button" id="a" style="position:absolute;width:200px;height:50px" onclick="out.textContent='Details offen'">Details</button>
      <button type="button" id="b" hidden style="position:absolute;width:200px;height:50px;z-index:5" onclick="out.textContent='GELÖSCHT'">Löschen</button></div><p id="out">nichts</p>
      <script>a.onmouseover = () => { b.hidden = false; };</script>`),
  '/popup': () => page(`<button type="button" onclick="window.open('/anderes')">Fenster öffnen</button>`),
  '/cookie': () => page(`<p id="c"></p><script>if (!document.cookie) document.cookie = 'wer=' + (location.hash.slice(1) || 'niemand'); c.textContent = document.cookie;</script>`),
  '/schema': () => page(`<p>Start</p><button type="button" id="f" onclick="location.href='file:///etc/hostname'">Datei</button><button type="button" id="d" onclick="location.href='data:text/html,<h1>DATEN</h1>'">Daten</button>`),
  '/fremd-gleiche-site': (other) => page(`<h1>Portal</h1><iframe src="${other}/login"></iframe>`),
  '/fremd-andere-site': (other) => page(`<h1>Portal</h1><iframe src="${other.replace('127.0.0.1', 'localhost')}/login"></iframe>`),
};

describe.skipIf(!CHROMIUM)('Browser auf dem Server (echtes Chromium)', () => {
  let server: http.Server;
  let second: http.Server;
  let udp: dgram.Socket;
  let udpPackets = 0;
  let url = '';
  let other = '';
  let made: ReturnType<typeof makeApp>;

  const listen = async (s: http.Server) => {
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    return (s.address() as { port: number }).port;
  };

  const request = (user: string, method: string, p: string, body?: unknown) =>
    made.app.request(`${BASE}/api/browser${p}`, { method, headers: { Authorization: `Bearer token-${user}-1234567890`, 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const agent = async (op: string, body: unknown, user = 'anna') => (await (await request(user, 'POST', `/agent/${op}`, body)).json()) as any;
  const openPage = async (p: string, user = 'anna', newTab = false) => {
    const r = await agent('open', { url: p.startsWith('http') ? p : url + p, newTab }, user);
    expect(r.content).toBeTruthy();
    return r.content as string;
  };
  const read = async (body: Record<string, unknown> = {}, user = 'anna') => (await agent('read', body, user)).content as string;
  /** Kennung des ersten Elements, dessen Zeile passt */
  const ref = (content: string, pattern: RegExp) => {
    const line = content.split('\n').find((l) => /^e\d+ /.test(l) && pattern.test(l));
    if (!line) throw new Error(`Kein Element ${pattern} in:\n${content}`);
    return line.split(' ')[0]!;
  };
  const session = async () => (await (await request('anna', 'GET', '/session')).json()) as { id: string };
  const input = async (events: unknown[], user = 'anna') => (await request(user, 'POST', `/session/${(await session()).id}/input`, { events })).json() as Promise<any>;
  /** Als Nutzer den vorderen Tab schließen (der Agent bekommt gesperrte Tabs nicht zu fassen) */
  const closeActive = async () => {
    const id = (await session()).id;
    const reader = (await request('anna', 'GET', `/session/${id}/stream`)).body!.getReader();
    const decoder = new FrameDecoder();
    let active: string | null | undefined;
    while (active === undefined) {
      for (const f of decoder.push((await reader.read()).value!)) {
        if (f.kind !== FRAME_STATE) continue;
        const e = JSON.parse(new TextDecoder().decode(f.payload)) as BrowserEvent;
        if (e.type === 'state') active = e.active;
      }
    }
    await reader.cancel();
    await input([{ type: 'closeTab', tab: active }]);
  };
  /** Prüfen und, falls nötig, mit Zustimmung ausführen */
  const confirmed = async (body: Record<string, unknown>) => {
    const c = await agent('check', { kind: 'act', ...body });
    expect(c.confirm?.ticket, JSON.stringify(c)).toBeTruthy();
    return agent('act', { ...body, ticket: c.confirm.ticket });
  };

  beforeAll(async () => {
    const handler: http.RequestListener = (req, res) => {
      const p = new URL(req.url!, 'http://x').pathname;
      const make = PAGES[p] as ((other: string) => string) | undefined;
      res.writeHead(make ? 200 : 404, { 'Content-Type': 'text/html; charset=utf-8' });
      res.end(make ? make(other) : 'fehlt');
    };
    server = http.createServer(handler);
    second = http.createServer(handler);
    const port = await listen(server);
    const otherPort = await listen(second);
    url = `http://127.0.0.1:${port}`;
    other = `http://127.0.0.1:${otherPort}`;
    udp = dgram.createSocket('udp4');
    udp.on('message', () => udpPackets++);
    await new Promise<void>((r) => udp.bind(0, '127.0.0.1', r));
    made = makeApp({
      serviceTokens: ['anna', 'ben', 'cem'].map((n) => ({ name: n, token: `token-${n}-1234567890` })),
      serverBrowser: { executable: CHROMIUM, allow: [`127.0.0.1:${port}`, `127.0.0.1:${otherPort}`, `localhost:${otherPort}`], maxSessions: 2 },
    });
  }, 60_000);

  afterAll(async () => {
    await made?.close();
    server?.closeAllConnections();
    second?.closeAllConnections();
    server?.close();
    second?.close();
    udp?.close();
  });

  it('öffnet eine Seite und liest Text, Tabelle und Elemente als fremden Inhalt', async () => {
    expect(await openPage('/app')).toContain('Geöffnet in Tab t1');
    const r = await read();
    expect(r).toContain('<webseite>');
    expect(r).toContain('# Ticket 42');
    expect(r).toContain('| Feld | Wert |\n| --- | --- |\n| Status | offen |\n| Prio | hoch |');
    expect(r).toMatch(/e\d+ button "Speichern"/);
    expect(r).toMatch(/e\d+ auswahl "Kategorie".*Optionen: Netzwerk \| Drucker/);
    expect(r).toMatch(/e\d+ checkbox "Dringend" \(nicht angehakt\)/);
  });

  it('klickt Harmloses direkt und verlangt für Speichern eine Zustimmung', async () => {
    const r = await read();
    const details = await agent('act', { action: 'click', ref: ref(r, /"Details"/) });
    expect(details.content).toContain('Details sichtbar');
    const save = ref(r, /"Speichern"/);
    const denied = await agent('act', { action: 'click', ref: save });
    expect(denied.isError).toBe(true);
    expect(denied.content).toContain('Zustimmung');
    expect(await read({ what: 'text' })).toContain('| Status | offen |');
    const ok = await confirmed({ action: 'click', ref: save });
    expect(ok.content).toContain('gespeichert');
  });

  it('bricht ab, wenn sich das Element zwischen Prüfung und Ausführung ändert', async () => {
    const r = await read();
    const button = ref(r, /"Löschen"/);
    const c = await agent('check', { kind: 'act', action: 'click', ref: button });
    await openPage('/app');
    const after = await agent('act', { action: 'click', ref: button, ticket: c.confirm.ticket });
    expect(after.isError).toBe(true);
    expect(after.content).toMatch(/veraltet/);
    // Ein Ticket für etwas anderes gilt nicht
    const fresh = await read();
    const other = await agent('check', { kind: 'act', action: 'click', ref: ref(fresh, /"Löschen"/) });
    const wrong = await agent('act', { action: 'click', ref: ref(fresh, /"Speichern"/), ticket: other.confirm.ticket });
    expect(wrong.content).toContain('seit der Rückfrage geändert');
  });

  it('lässt Dialoge nur den Nutzer beantworten', async () => {
    const r = await read();
    const clicked = await confirmed({ action: 'click', ref: ref(r, /"Löschen"/) });
    expect(clicked.content).toContain('Dialog');
    expect((await agent('read', {})).content).toContain('Dialog offen');
    await input([{ type: 'dialog', accept: false }]);
    expect(await read({ what: 'text' })).toContain('behalten');
  });

  it('füllt ein Formular aus und fragt erst beim Absenden', async () => {
    await openPage('/app');
    const r = await read();
    const act = async (body: Record<string, unknown>) => {
      const out = await agent('act', body);
      expect(out.isError, out.content).toBeFalsy();
      return out.content as string;
    };
    await act({ action: 'type', ref: ref(r, /textbox "Betreff"/), text: 'Drucker streikt – Büro Süd' });
    await act({ action: 'select', ref: ref(r, /auswahl "Kategorie"/), text: 'Drucker' });
    await act({ action: 'click', ref: ref(r, /checkbox "Dringend"/) });
    await act({ action: 'click', ref: ref(r, /radio "Zuhause"/) });
    await act({ action: 'type', ref: ref(r, /datum "Fällig"/), text: '24.12.2026' });
    const after = await read({ what: 'elements' });
    expect(after).toContain('Wert: „Drucker streikt – Büro Süd“');
    expect(after).toContain('Wert: Drucker');
    expect(after).toMatch(/checkbox "Dringend" \(angehakt\)/);
    expect(after).toMatch(/radio "Zuhause" \(angehakt\)/);
    expect(after).toContain('Wert: „2026-12-24“');
    const submit = await agent('check', { kind: 'act', action: 'click', ref: ref(after, /"Weiter"/) });
    expect(submit.confirm.reason).toContain('Formular');
    const enter = await agent('check', { kind: 'act', action: 'key', ref: ref(after, /textbox "Betreff"/), text: 'Enter' });
    expect(enter.confirm.reason).toContain('Formular');
    const save = await agent('check', { kind: 'act', action: 'key', text: 'Control+s' });
    expect(save.confirm).toBeTruthy();
    const sent = await confirmed({ action: 'click', ref: ref(after, /"Weiter"/) });
    expect(sent.content).toContain('abgeschickt');
  });

  it('bedient selbst gebaute Auswahllisten, Dialogfenster, neu aufgebaute Ansichten und Nachladen', async () => {
    await openPage('/widgets');
    let r = await read();
    await agent('act', { action: 'click', ref: ref(r, /combobox "Abteilung"/) });
    r = await read();
    await agent('act', { action: 'click', ref: ref(r, /option "Vertrieb"/) });
    expect(await read({ what: 'text' })).toContain('Vertrieb');

    r = await read();
    const more = ref(r, /"Mehr anzeigen"/);
    await agent('act', { action: 'click', ref: more });
    r = await read();
    expect(r).toContain('[Dialog „Einstellungen“]');
    expect(r).toMatch(/"Schließen" \[im Dialog „Einstellungen“\]/);
    const covered = await agent('act', { action: 'click', ref: more });
    expect(covered.content).toContain('verdeckt');
    await agent('act', { action: 'click', ref: ref(r, /"Schließen"/) });

    r = await read();
    const entry = ref(r, /"Eintrag A"/);
    await confirmed({ action: 'click', ref: ref(r, /"Neu aufbauen"/) });
    const stale = await agent('act', { action: 'click', ref: entry });
    expect(stale.content).toContain('veraltet');
    expect(await read()).toContain('Eintrag B');

    r = await read();
    expect(r).not.toContain('Zeile 11');
    const list = ref(r, /"Protokoll"/);
    const scrolled = await agent('act', { action: 'scroll', ref: list, text: 'bottom' });
    expect(scrolled.content).toContain('Zeile 11');
  });

  it('pausiert bei Anmeldefeldern: kein Inhalt, keine Adresse, nichts zu tun', async () => {
    await openPage('/login');
    const r = await read();
    expect(r).toContain('Der Nutzer muss sich anmelden');
    expect(r).not.toContain('GEHEIMTEXT');
    expect(r).not.toContain('hunter2');
    expect(r).not.toContain('/login');
    expect((await agent('act', { action: 'scroll' })).content).toContain('anmelden');
    expect((await agent('open', { url: `${url}/app` })).content).toContain('anmelden');
    for (const p of ['/fremd-gleiche-site', '/fremd-andere-site']) {
      await openPage(p, 'anna', true);
      expect(await read(), p).toContain('Der Nutzer muss sich anmelden');
      await closeActive();
    }
  });

  it('liest und beschreibt Kartenfelder nie', async () => {
    await openPage('/karte', 'anna', true);
    const r = await read();
    expect(r).not.toContain('4111');
    expect(r).toContain('geschützt');
    const card = ref(r, /"Kartennummer"/);
    expect((await agent('act', { action: 'type', ref: card, text: '1' })).content).toContain('schreibe ich nie');
    expect((await agent('write', { ref: card, markdown: '1', mode: 'replace' })).content).toContain('schreibe ich nie');
  });

  it('gibt nicht freigegebene Tabs nicht preis', async () => {
    const opened = await openPage('/anderes', 'anna', true);
    const tab = /Tab (t\d+)/.exec(opened)![1]!;
    await input([{ type: 'share', tab, shared: false }]);
    const r = await read();
    expect(r).toContain('nicht für den Agenten freigegeben');
    expect(r).not.toContain('angekommen');
    expect(r).not.toContain('/anderes');
    const list = await read({ tab: 't1' });
    expect(list).toContain(`${tab}* (nicht freigegeben)`);
    await input([{ type: 'closeTab', tab }]);
  });

  it('liest aus einem Tab und schreibt formatiert in einen anderen, der nicht vorn ist', async () => {
    await openPage('/app', 'anna', true);
    const source = /Gelesen: Tab (t\d+)/.exec(await read())![1]!;
    const editor = /Tab (t\d+)/.exec(await openPage('/editor', 'anna', true))![1]!;
    await input([{ type: 'activate', tab: source }]);
    const data = await read({ tab: source });
    expect(data).toContain('| Prio | hoch |');
    const target = await read({ tab: editor });
    const id = /\[Editor (e\d+)\]/.exec(target)![1]!;
    const out = await agent('write', { ref: id, markdown: '## Ticket 42\n\n- Prio: hoch\n- Status: **offen**', mode: 'append' });
    expect(out.content, out.content).toContain('vom Editor selbst übernommen');
    expect(out.content).toContain('3 von 3');
    expect(out.content).toContain('1 Überschriften und 2 Listenpunkte');
    const after = await read({ tab: editor, what: 'text' });
    expect(after).toContain('Bestehend');
    expect(after).toContain('## Ticket 42');
    expect(after).toContain('- Status: offen');
    // der vordere Tab blieb vorn
    expect(await read()).toContain(`${source}*`);
    // Klick in einem Tab im Hintergrund
    const btn = await read({ tab: source });
    await input([{ type: 'activate', tab: editor }]);
    const clicked = await agent('act', { action: 'click', ref: ref(btn, /"Details"/) });
    expect(clicked.content).toContain('Details sichtbar');
  });

  it('schreibt in den TinyMCE-artigen Editor im gleich-ursprünglichen Rahmen', async () => {
    await openPage('/tiny', 'anna', true);
    const r = await read();
    const id = /\[Editor (e\d+)\]/.exec(r)![1]!;
    const out = await agent('write', { ref: id, markdown: '# Anleitung\n\n1. Client laden\n2. Anmelden\n\n<script>alert(1)</script>\n\n[x](javascript:alert(1))', mode: 'replace' });
    expect(out.content, out.content).toContain('vom Editor selbst übernommen');
    expect(out.isError).toBeFalsy();
    const after = await read({ what: 'text' });
    expect(after).toContain('# Anleitung');
    expect(after).toContain('1. Client laden');
    expect(after).toContain('2. Anmelden');
    expect(after).not.toContain('javascript:');
  });

  it('schreibt auch ohne eigene Einfüge-Behandlung und in normale Felder als reinen Text', async () => {
    await openPage('/schlicht');
    const r = await read();
    const rich = await agent('write', { ref: /\[Editor (e\d+)\]/.exec(r)![1], markdown: '## Titel\n\n- eins', mode: 'replace' });
    expect(rich.content, rich.content).toContain('als HTML eingefügt');
    expect(rich.content).toContain('1 Überschriften und 1 Listenpunkte');
    const plain = await agent('write', { ref: ref(r, /"Kommentar"/), markdown: '**Hallo**\n\n- Welt', mode: 'replace' });
    expect(plain.content, plain.content).toContain('reinen Text');
    expect(await read({ what: 'elements' })).toContain('Wert: „Hallo - Welt“');
  });

  it('macht Popups zu Tabs', async () => {
    await openPage('/popup');
    const r = await read();
    const out = await agent('act', { action: 'click', ref: ref(r, /"Fenster öffnen"/) });
    expect(out.content).toContain('Neuer Tab');
    expect(await read()).toContain('angekommen');
  });

  it('sperrt nicht gelistete Hosts und andere Adressarten', async () => {
    const port = new URL(url).port;
    const blocked = await agent('open', { url: `http://localhost:${port}/app` });
    expect(blocked.content).toContain('nicht freigegeben');
    expect((await request('anna', 'POST', '/agent/open', { url: 'file:///etc/passwd' })).status).toBe(400);
    expect((await request('anna', 'POST', `/session/${(await session()).id}/input`, { events: [{ type: 'navigate', url: 'chrome://version' }] })).status).toBe(400);
    // Auch die Seite selbst kommt nicht dorthin
    await openPage('/schema', 'anna', true);
    const r = await read();
    await agent('act', { action: 'click', ref: ref(r, /"Datei"/) });
    await agent('act', { action: 'click', ref: ref(r, /"Daten"/) });
    const after = await read();
    expect(after).toContain('Start');
    expect(after).not.toContain('DATEN');
  });

  it('hält ein Formular mit Suchfeld nicht für eine Suche und liest keine Schlüssel', async () => {
    await openPage('/suche');
    const r = await read();
    expect(r).not.toContain('abc-geheim-123');
    expect(r).not.toContain('8642');
    expect(r).toContain('Notiz');
    for (const action of [{ action: 'click', ref: ref(r, /"Los"/) }, { action: 'key', text: 'Enter', ref: ref(r, /"Kommentar"/) }, { action: 'key', text: 'Enter', ref: ref(r, /"Kunde suchen"/) }]) {
      expect((await agent('act', action)).content, JSON.stringify(action)).toContain('Zustimmung');
    }
    expect((await agent('act', { action: 'key', text: 'Enter', ref: ref(r, /"Volltext"/) })).content).toContain('Andere Seite');
  });

  it('klickt nicht, wenn sich beim Überfahren etwas anderes unter den Zeiger schiebt', async () => {
    await openPage('/tausch');
    const r = await agent('act', { action: 'click', ref: ref(await read(), /"Details"/) });
    expect(r.isError).toBe(true);
    expect(await read()).toContain('nichts');
  });

  it('sperrt den Agenten auf Fehler- und Warnseiten des Browsers', async () => {
    // HTTPS gegen einen HTTP-Server ergibt dieselbe Art Seite wie die Warnung vor einem ungültigen Zertifikat
    const failed = await agent('open', { url: `${url.replace('http:', 'https:')}/app` });
    expect(failed.isError).toBe(true);
    for (const r of [await agent('read', {}), await agent('act', { action: 'key', text: 't' }), await agent('act', { action: 'wait' })]) {
      expect(r.isError, JSON.stringify(r)).toBe(true);
      expect(r.content).toContain('Fehler- oder Warnseite');
    }
    // Auch der Nutzer kommt nicht daran vorbei (Klick, „thisisunsafe“); er sieht einen Hinweis
    await input([{ type: 'mouse', action: 'up', x: 100, y: 100, button: 'left', clickCount: 1 }, ...[...'thisisunsafe'].map((key) => ({ type: 'key', action: 'down', key, text: key }))]);
    expect((await agent('read', {})).content).toContain('Fehler- oder Warnseite');
    // Weiter geht es mit einer anderen Adresse
    expect(await openPage('/anderes')).toContain('Geöffnet');
    expect(await read()).toContain('angekommen');
  });

  it.skipIf(process.platform !== 'linux')('erholt sich, wenn eine Seite abstürzt', async () => {
    await openPage('/anderes');
    // Nur Seitenprozesse des Chromium, das dieser Test gestartet hat
    const parents = new Map<number, number>();
    const renderers: number[] = [];
    for (const d of fs.readdirSync('/proc').filter((x) => /^\d+$/.test(x))) {
      try {
        parents.set(Number(d), Number(/^PPid:\s*(\d+)/m.exec(fs.readFileSync(`/proc/${d}/status`, 'utf8'))![1]));
        if (fs.readFileSync(`/proc/${d}/cmdline`, 'utf8').includes('--type=renderer')) renderers.push(Number(d));
      } catch {
        /* inzwischen beendet */
      }
    }
    const mine = (pid: number): boolean => pid === process.pid || (parents.has(pid) && pid > 1 && mine(parents.get(pid)!));
    const targets = renderers.filter(mine);
    expect(targets.length).toBeGreaterThan(0);
    for (const pid of targets) process.kill(pid, 'SIGKILL');
    await new Promise((r) => setTimeout(r, 500));
    const t0 = Date.now();
    expect((await agent('read', {})).content).toContain('abgestürzt');
    expect(Date.now() - t0).toBeLessThan(2000);
    expect(await openPage('/anderes')).toContain('Geöffnet');
    expect(await read()).toContain('angekommen');
  });

  it('liefert Bilder und nimmt Eingaben an', async () => {
    await openPage('/schlicht', 'anna', true);
    const s = (await session()).id;
    const res = await request('anna', 'GET', `/session/${s}/stream`);
    const reader = res.body!.getReader();
    const decoder = new FrameDecoder();
    let images = 0;
    let state: Extract<BrowserEvent, { type: 'state' }> | undefined;
    const pump = async (until: () => boolean) => {
      while (!until()) {
        const { value, done } = await reader.read();
        if (done) return;
        for (const f of decoder.push(value)) {
          if (f.kind === FRAME_IMAGE) {
            expect([f.payload[0], f.payload[1]]).toEqual([0xff, 0xd8]);
            images++;
          } else if (f.kind === FRAME_STATE) {
            const e = JSON.parse(new TextDecoder().decode(f.payload)) as BrowserEvent;
            if (e.type === 'state') state = e;
          }
        }
      }
    };
    await pump(() => images > 0 && !!state);
    const before = images;
    // In die erste Zeile klicken und tippen
    await input([
      { type: 'resize', width: 1100, height: 700 },
      { type: 'mouse', action: 'down', x: 100, y: 40, button: 'left', buttons: 1, clickCount: 1 },
      { type: 'mouse', action: 'up', x: 100, y: 40, button: 'left', clickCount: 1 },
      { type: 'text', text: 'Grüße ' },
      { type: 'key', action: 'down', key: 'ä', text: 'ä' },
      { type: 'key', action: 'up', key: 'ä' },
    ]);
    await pump(() => images > before && state?.viewport.width === 1100);
    expect(await read({ what: 'text' })).toContain('Grüße ä');
    await input([{ type: 'key', action: 'down', key: 'a', code: 'KeyA', modifiers: 2 }, { type: 'key', action: 'up', key: 'a', code: 'KeyA', modifiers: 2 }]);
    expect((await input([{ type: 'copy' }])).clipboard.text).toContain('Grüße ä');
    await input([{ type: 'paste', text: 'eingefügt', html: '<b>eingefügt</b>' }]);
    expect(await read({ what: 'text' })).toContain('eingefügt');
    await reader.cancel();
  }, 40_000);

  it('lässt WebRTC nicht am Proxy vorbei', async () => {
    const port = (udp.address() as { port: number }).port;
    PAGES['/webrtc'] = () =>
      page(`<p id="s">läuft</p><script>const pc = new RTCPeerConnection({iceServers:[{urls:'stun:127.0.0.1:${port}'}]}); pc.createDataChannel('x'); pc.createOffer().then((o) => pc.setLocalDescription(o)); setTimeout(() => s.textContent = 'fertig', 2000);</script>`);
    await openPage('/webrtc', 'anna', true);
    await agent('act', { action: 'wait', text: 'fertig' });
    expect(udpPackets).toBe(0);
  });

  it('trennt die Nutzer, begrenzt die Plätze und löscht den Kontext beim Ende', async () => {
    // Mit leerer Sitzung beginnen (die vorige hat die Höchstzahl an Tabs erreicht)
    await request('anna', 'DELETE', `/session/${(await session()).id}`);
    await openPage('/cookie#anna', 'anna', true);
    expect(await read()).toContain('wer=anna');
    await openPage('/cookie#ben', 'ben');
    expect(await read({}, 'ben')).toContain('wer=ben');
    expect(await read({}, 'ben')).not.toContain('anna');

    const anna = (await session()).id;
    expect((await request('ben', 'GET', `/session/${anna}/stream`)).status).toBe(404);
    expect((await request('ben', 'POST', `/session/${anna}/input`, { events: [] })).status).toBe(404);
    expect((await request('ben', 'DELETE', `/session/${anna}`)).status).toBe(404);

    const full = await request('cem', 'POST', '/session', {});
    expect(full.status).toBe(429);
    expect(((await full.json()) as any).error.message).toContain('belegt');

    expect((await request('anna', 'DELETE', `/session/${anna}`)).status).toBe(204);
    expect((await session()).id).toBeNull();
    await openPage('/cookie#neu', 'anna');
    expect(await read()).toContain('wer=neu');
    expect(await read()).not.toContain('wer=anna');
  });
});
