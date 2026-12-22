/** Office-Vorlagen: Rechte, Prüfung der Dateien, Standardvorlage je Art, Ersetzen, Löschen, Download. */
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { GatewayClient } from '@bh/model-client';
import { sealToken, userFromClaims } from '../src/auth.js';
import { TEMPLATE_LIMITS, templateName } from '../src/templates.js';
import { BASE, makeApp } from './helpers.js';

const SESSION = 'x'.repeat(40);
const provider = (n: string) => ({ type: 'oauth2', public: false, clientId: n, authorizationEndpoint: `https://${n}.example/a`, tokenEndpoint: `https://${n}.example/t`, userinfoEndpoint: `https://${n}.example/u` });

async function office(kind: 'docx' | 'pptx', extra: Record<string, string> = {}, types = '<Types/>'): Promise<Uint8Array> {
  const zip = new JSZip();
  zip.file('[Content_Types].xml', types);
  zip.file(kind === 'docx' ? 'word/document.xml' : 'ppt/presentation.xml', '<x/>');
  for (const [k, v] of Object.entries(extra)) zip.file(k, v);
  return zip.generateAsync({ type: 'uint8array', compression: 'DEFLATE' });
}

function setup() {
  const m = makeApp({ auth: { mode: 'oidc', ...provider('haupt'), providers: [{ id: 'partner', ...provider('partner') }] } });
  const login = (providerId: string, sub: string, roles: string[] = []) => {
    const cfg = m.config.auth.providers.find((p) => p.id === providerId)!;
    const user = userFromClaims({ sub, name: sub }, cfg);
    user.roles.push(...roles);
    return { Cookie: `bh_session=${sealToken(SESSION, { user, provider: providerId, exp: Date.now() + 3_600_000 })}` };
  };
  const admin = login('haupt', 'anna', ['admin']);
  const user = login('haupt', 'bert');
  const extern = login('partner', 'zora');
  const get = (path: string, headers: Record<string, string> = user) => m.app.request(`${BASE}${path}`, { headers });
  const upload = (name: string, bytes: Uint8Array, headers: Record<string, string> = admin) =>
    m.app.request(`${BASE}/api/admin/templates?name=${encodeURIComponent(name)}`, { method: 'POST', headers: { 'Content-Type': 'application/octet-stream', ...headers }, body: bytes as BodyInit });
  const add = async (name: string, kind: 'docx' | 'pptx' = 'docx') => (await upload(name, await office(kind))).json() as Promise<any>;
  const patch = (id: string, body: unknown, headers: Record<string, string> = admin) =>
    m.app.request(`${BASE}/api/admin/templates/${id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body) });
  const remove = (id: string, headers: Record<string, string> = admin) => m.app.request(`${BASE}/api/admin/templates/${id}`, { method: 'DELETE', headers });
  const list = async (headers: Record<string, string> = user) => ((await (await get('/api/templates', headers)).json()) as any).templates as any[];
  const standards = async () => (await list()).filter((t) => t.standard).map((t) => t.name);
  return { ...m, admin, user, extern, get, upload, add, patch, remove, list, standards };
}

describe('Office-Vorlagen', () => {
  it('nur Administratoren verwalten, nur Angemeldete lesen', async () => {
    const s = setup();
    const t = await s.add('Brief.docx');
    for (const headers of [s.user, s.extern]) {
      expect((await s.upload('Neu.docx', await office('docx'), headers)).status).toBe(403);
      expect((await s.patch(t.id, { standard: false }, headers)).status).toBe(403);
      expect((await s.remove(t.id, headers)).status).toBe(403);
    }
    expect((await s.upload('Neu.docx', await office('docx'), {})).status).toBe(401);
    expect((await s.get('/api/templates', {})).status).toBe(401);
    expect((await s.get(`/api/templates/${t.id}/file`, {})).status).toBe(401);
    expect((await s.upload('Neu.docx', await office('docx'), { ...s.admin, Origin: 'https://fremd.example' })).status).toBe(403);
    expect(await s.list()).toHaveLength(1);
  });

  it('ohne Firmenzugriff: leere Liste, keine Datei, nichts in /api/config', async () => {
    const s = setup();
    const t = await s.add('Brief.docx');
    expect(await s.list(s.extern)).toEqual([]);
    expect((await s.get(`/api/templates/${t.id}/file`, s.extern)).status).toBe(404);
    expect(((await (await s.get('/api/config', s.extern)).json()) as any).templates).toEqual([]);
    expect(((await (await s.get('/api/config')).json()) as any).templates).toEqual([t]);
  });

  it('nimmt .docx, .dotx, .pptx, .potx und liefert dieselben Bytes zurück', async () => {
    const s = setup();
    for (const [file, kind] of [['A.docx', 'docx'], ['B.DOTX', 'docx'], ['C.pptx', 'pptx'], ['Blaues Büro (1).potx', 'pptx']] as const) {
      const bytes = await office(kind);
      const res = await s.upload(file, bytes);
      expect(res.status, file).toBe(201);
      const t = (await res.json()) as any;
      expect(t).toMatchObject({ kind, size: bytes.length, name: file.replace(/\.\w+$/, '') });
      expect(t).not.toHaveProperty('data');
      const download = await s.get(`/api/templates/${t.id}/file`);
      expect(new Uint8Array(await download.arrayBuffer())).toEqual(bytes);
      expect(download.headers.get('content-disposition')).toContain(`.${file.split('.').pop()!.toLowerCase()}`);
    }
    expect((await s.get('/api/templates/gibtsnicht/file')).status).toBe(404);
  });

  it('lehnt Makros, alte Formate und ungültige Dateien ab', async () => {
    const s = setup();
    const ok = await office('docx');
    const cases: [string, Uint8Array, RegExp][] = [
      ['a.docm', ok, /Makros/],
      ['a.dotm', ok, /Makros/],
      ['a.pptm', ok, /Makros/],
      ['a.potm', ok, /Makros/],
      ['a.doc', ok, /alte Office-Format/],
      ['a.ppt', ok, /alte Office-Format/],
      ['a.xlsx', ok, /Erlaubt sind nur/],
      ['ohne-endung', ok, /Erlaubt sind nur/],
      ['a.docx', new TextEncoder().encode('kein ZIP'), /keine gültige Word/],
      ['a.docx', ok.slice(0, ok.length - 30), /keine gültige Word/],
      ['a.docx', await office('pptx'), /keine gültige Word/],
      ['a.pptx', ok, /keine gültige PowerPoint/],
      ['a.docx', await new JSZip().file('word/document.xml', '<x/>').generateAsync({ type: 'uint8array' }), /keine gültige/],
      ['a.docx', await office('docx', { 'word/vbaProject.bin': 'x' }), /Makros/],
      ['a.docx', await office('docx', { 'word/VBAPROJECT.BIN': 'x' }), /Makros/],
      ['a.docx', await office('docx', {}, '<Types><Override ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>'), /Makros/],
      ['...docx', ok, /Dateiname/],
    ];
    for (const [name, bytes, message] of cases) {
      const res = await s.upload(name, bytes);
      expect(res.status, name).toBe(400);
      expect(((await res.json()) as any).error.message, name).toMatch(message);
    }
    expect(await s.list()).toEqual([]);
  });

  it('wehrt ZIP-Bomben und zu große Dateien ab', async () => {
    const s = setup();
    const message = async (bytes: Uint8Array) => ((await (await s.upload('a.docx', bytes)).json()) as any).error.message as string;
    // [Content_Types].xml bläht sich beim Entpacken auf
    const bloated = await office('docx', {}, '<Types>' + ' '.repeat(TEMPLATE_LIMITS.contentTypesBytes));
    expect(await message(bloated)).toMatch(/entpackt zu groß/);
    // Verzeichnis nennt eine riesige entpackte Größe
    const lying = Buffer.from(await office('docx'));
    lying.writeUInt32LE(0xf0000000, lying.indexOf('PK\x01\x02') + 24);
    expect(await message(lying)).toMatch(/entpackt zu groß/);
    const many = Object.fromEntries(Array.from({ length: TEMPLATE_LIMITS.entries }, (_, i) => [`t/${i}`, '']));
    expect(await message(await office('docx', many))).toMatch(/zu viele Teile/);
    expect((await s.upload('a.docx', new Uint8Array(TEMPLATE_LIMITS.fileBytes + 1))).status).toBe(413);
    expect(await s.list()).toEqual([]);
  });

  it('höchstens eine Standardvorlage je Art', async () => {
    const s = setup();
    const a = await s.add('A.docx');
    const b = await s.add('B.docx');
    const p = await s.add('P.pptx', 'pptx');
    expect([a.standard, b.standard, p.standard]).toEqual([true, false, true]);
    expect((await s.patch(b.id, { standard: true })).status).toBe(200);
    expect(await s.standards()).toEqual(['B', 'P']);
    // Keine: eingebaute Gestaltung; ein weiterer Upload ändert daran nichts
    await s.patch(b.id, { standard: false });
    await s.add('C.docx');
    expect(await s.standards()).toEqual(['P']);
    // Nach dem Löschen der Standardvorlage rückt keine nach
    await s.patch(a.id, { standard: true });
    expect((await s.remove(a.id)).status).toBe(200);
    expect((await s.remove(a.id)).status).toBe(404);
    expect((await s.get(`/api/templates/${a.id}/file`)).status).toBe(404);
    expect(await s.standards()).toEqual(['P']);
  });

  it('gleicher Name und gleiche Art ersetzen die Datei', async () => {
    const s = setup();
    await s.add('Erste.docx');
    const t = await s.add('Brief.docx');
    await s.patch(t.id, { description: 'für Briefe', standard: true });
    const bytes = await office('docx', { 'word/styles.xml': '<neu/>' });
    const res = await s.upload('Brief.dotx', bytes);
    expect(res.status).toBe(200);
    expect(await res.json()).toMatchObject({ id: t.id, description: 'für Briefe', standard: true, size: bytes.length });
    expect(new Uint8Array(await (await s.get(`/api/templates/${t.id}/file`)).arrayBuffer())).toEqual(bytes);
    // Gleicher Name, andere Art: eigene Vorlage
    expect((await s.upload('Brief.potx', await office('pptx'))).status).toBe(201);
    expect(await s.list()).toHaveLength(3);
  });

  it('ändert Name und Beschreibung mit Prüfung', async () => {
    const s = setup();
    const a = await s.add('A.docx');
    const b = await s.add('B.docx');
    expect(await (await s.patch(a.id, { name: ' Kopf/Bogen ', description: ' wofür ' })).json()).toMatchObject({ name: 'Kopf Bogen', description: 'wofür', standard: true, updated: a.updated });
    expect(await (await s.patch(a.id, { description: '' })).json()).not.toHaveProperty('description');
    expect((await s.patch(b.id, { name: 'Kopf Bogen' })).status).toBe(409);
    for (const bad of [{ name: '' }, { description: 'x'.repeat(501) }, { standard: 'ja' }]) expect((await s.patch(a.id, bad)).status).toBe(400);
    expect((await s.patch('gibtsnicht', {})).status).toBe(404);
  });

  it('höchstens 30 Vorlagen; Ersetzen geht trotzdem', async () => {
    const s = setup();
    for (let i = 0; i < TEMPLATE_LIMITS.count; i++) await s.add(`V${i}.docx`);
    expect((await s.upload('Zuviel.docx', await office('docx'))).status).toBe(409);
    expect((await s.upload('V0.docx', await office('docx'))).status).toBe(200);
  });

  it('bereinigt Namen', () => {
    expect(templateName('..\\..//Firmen\u202eBrief\n: 2026')).toBe('FirmenBrief 2026');
    expect([...templateName('ä'.repeat(200))]).toHaveLength(100);
  });

  it('passt zum GatewayClient', async () => {
    const s = makeApp();
    const client = new GatewayClient({ baseUrl: BASE, fetchImpl: s.fetchImpl });
    const bytes = await office('pptx');
    const t = await client.uploadOfficeTemplate('Folien Ü&?.potx', bytes);
    expect(t.name).toBe('Folien Ü&');
    await client.updateOfficeTemplate(t.id, { description: 'Vorträge' });
    expect((await client.officeTemplates()).templates).toMatchObject([{ id: t.id, description: 'Vorträge', standard: true }]);
    expect(await client.officeTemplate(t.id)).toEqual(bytes);
    await expect(client.uploadOfficeTemplate('a.docm', bytes)).rejects.toThrow(/Makros/);
    await client.deleteOfficeTemplate(t.id);
    await expect(client.officeTemplate(t.id)).rejects.toThrow(/nicht gefunden/);
  });
});
