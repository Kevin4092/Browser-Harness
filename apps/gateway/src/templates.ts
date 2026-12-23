/**
 * Office-Vorlagen: Administratoren laden Word- und PowerPoint-Vorlagen zentral hoch, neue Dokumente verwenden die
 * Standardvorlage ihrer Art. GET /api/templates (Angemeldete mit Firmenzugriff) und /api/admin/templates (Verwaltung).
 * Tabelle: office_templates (db.ts).
 *
 * Beim Hochladen wird nicht der Endung getraut. Entpackt wird nur [Content_Types].xml, und das mit fester Obergrenze.
 */
import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import JSZip from 'jszip';
import type { GatewayUser, OfficeTemplate } from '@bh/model-client';
import { hasCompanyAccess } from './auth.js';
import { errorBody, type AppEnv, type Ctx } from './context.js';
import type { Sql } from './db.js';

export const TEMPLATE_LIMITS = {
  fileBytes: 30 * 1024 * 1024,
  count: 30,
  nameChars: 100,
  descriptionChars: 500,
  /** Einträge im ZIP */
  entries: 5_000,
  /** Alle Einträge zusammen, entpackt (laut Verzeichnis) */
  unpackedBytes: 300 * 1024 * 1024,
  contentTypesBytes: 1024 * 1024,
} as const;

type Kind = OfficeTemplate['kind'];

const FORMATS: Record<string, { kind: Kind; main: string; mime: string }> = {
  docx: { kind: 'docx', main: 'word/document.xml', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' },
  dotx: { kind: 'docx', main: 'word/document.xml', mime: 'application/vnd.openxmlformats-officedocument.wordprocessingml.template' },
  pptx: { kind: 'pptx', main: 'ppt/presentation.xml', mime: 'application/vnd.openxmlformats-officedocument.presentationml.presentation' },
  potx: { kind: 'pptx', main: 'ppt/presentation.xml', mime: 'application/vnd.openxmlformats-officedocument.presentationml.template' },
};
const MACRO = ['docm', 'dotm', 'pptm', 'potm', 'ppsm'];
const OLD = ['doc', 'dot', 'ppt', 'pot', 'pps'];

const MACRO_ERROR = 'Vorlagen mit Makros sind nicht erlaubt. Speichere die Datei ohne Makros als .dotx bzw. .potx.';
const TOO_BIG = `Die Datei ist zu groß (höchstens ${TEMPLATE_LIMITS.fileBytes / 1024 / 1024} MB).`;
const BOMB = 'Die Datei ist entpackt zu groß oder hat zu viele Teile.';

/** Steuerzeichen und unsichtbare Richtungszeichen */
const INVISIBLE = /[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g;

export function templateName(raw: string): string {
  const clean = raw.normalize('NFC').replace(INVISIBLE, '').replace(/[<>:"/\\|?*]/g, ' ').replace(/\s+/g, ' ').replace(/^[\s.]+/, '');
  return [...clean].slice(0, TEMPLATE_LIMITS.nameChars).join('').trim();
}

/** Liest einen Eintrag als Text und bricht ab, sobald er größer als `max` wird; die Größenangabe im ZIP kann lügen. */
function readCapped(file: JSZip.JSZipObject, max: number): Promise<string | null> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    const stream = file.nodeStream('nodebuffer');
    stream.on('data', (chunk: Buffer) => {
      size += chunk.length;
      if (size <= max) return void chunks.push(chunk);
      stream.pause();
      resolve(null);
    });
    stream.on('error', reject);
    stream.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
  });
}

/** Zählt die Verzeichniseinträge, bevor das ZIP eingelesen wird (höchstens `max` + 1). */
function countEntries(bytes: Buffer, max: number): number {
  let n = 0;
  for (let i = bytes.indexOf('PK\x01\x02'); i >= 0 && n <= max; i = bytes.indexOf('PK\x01\x02', i + 4)) n++;
  return n;
}

/** Prüft eine hochgeladene Datei; liefert Art und Endung oder eine Fehlermeldung. */
export async function checkTemplate(filename: string, bytes: Buffer): Promise<{ kind: Kind; ext: string } | string> {
  const ext = /\.([A-Za-z0-9]+)$/.exec(filename)?.[1]?.toLowerCase() ?? '';
  if (MACRO.includes(ext)) return MACRO_ERROR;
  if (OLD.includes(ext)) return 'Das alte Office-Format wird nicht unterstützt. Speichere die Datei in Word bzw. PowerPoint als .dotx oder .potx.';
  const format = Object.hasOwn(FORMATS, ext) ? FORMATS[ext] : undefined;
  if (!format) return 'Erlaubt sind nur Word (.docx, .dotx) und PowerPoint (.pptx, .potx).';
  const invalid = `Das ist keine gültige ${format.kind === 'docx' ? 'Word' : 'PowerPoint'}-Datei (beschädigt, passwortgeschützt oder nur umbenannt).`;
  if (bytes.length < 4 || bytes.readUInt32LE(0) !== 0x04034b50) return invalid;
  if (countEntries(bytes, TEMPLATE_LIMITS.entries) > TEMPLATE_LIMITS.entries) return BOMB;
  try {
    const zip = await JSZip.loadAsync(bytes);
    const files = Object.values(zip.files);
    // >>> 0: jszip liest Größen ab 2 GB als negative Zahl
    const unpacked = files.reduce((n, f) => n + (((f as unknown as { _data?: { uncompressedSize: number } })._data?.uncompressedSize ?? 0) >>> 0), 0);
    if (unpacked > TEMPLATE_LIMITS.unpackedBytes) return BOMB;
    if (files.some((f) => /(^|[/\\])vbaProject\.bin$/i.test(f.name))) return MACRO_ERROR;
    const types = zip.file('[Content_Types].xml');
    if (!types || !zip.file(format.main)) return invalid;
    const xml = await readCapped(types, TEMPLATE_LIMITS.contentTypesBytes);
    if (xml === null) return BOMB;
    if (/macroEnabled|vbaProject/i.test(xml)) return MACRO_ERROR;
    if (!xml.includes('<Types')) return invalid;
  } catch {
    return invalid;
  }
  return { kind: format.kind, ext };
}

interface Row {
  id: string;
  name: string;
  kind: Kind;
  ext: string;
  description: string;
  standard: number;
  size: number;
  updated: number;
}

const COLUMNS = 'id, name, kind, ext, description, standard, size, updated';

const toTemplate = (r: Row): OfficeTemplate => ({
  id: r.id,
  name: r.name,
  kind: r.kind,
  ...(r.description ? { description: r.description } : {}),
  standard: !!r.standard,
  size: r.size,
  updated: r.updated,
});

const find = (db: Sql, id: string) => db.get<Row>(`SELECT ${COLUMNS} FROM office_templates WHERE id = ?`, id);

/** Vorlagen ohne Bytes; ohne Firmenzugriff leer. */
export async function listTemplates(ctx: Ctx, user: GatewayUser): Promise<OfficeTemplate[]> {
  if (!hasCompanyAccess(user)) return [];
  const rows = await ctx.db.all<Row>(`SELECT ${COLUMNS} FROM office_templates`);
  return rows.sort((a, b) => a.kind.localeCompare(b.kind) || a.name.localeCompare(b.name, 'de')).map(toTemplate);
}

export function templateRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();

  r.get('/', async (c) => c.json({ templates: await listTemplates(ctx, c.get('user')!) }));

  r.get('/:id/file', async (c) => {
    const row = hasCompanyAccess(c.get('user')!)
      ? await ctx.db.get<Row & { data: Uint8Array }>(`SELECT ${COLUMNS}, data FROM office_templates WHERE id = ?`, c.req.param('id'))
      : undefined;
    if (!row) return c.json(errorBody('Vorlage nicht gefunden.', 'not_found'), 404);
    const { data } = row;
    const file = `${row.name}.${row.ext}`;
    const encoded = encodeURIComponent(file).replace(/['()*]/g, (x) => `%${x.charCodeAt(0).toString(16).toUpperCase()}`);
    return c.body(new Uint8Array(data), 200, {
      'Content-Type': FORMATS[row.ext]!.mime,
      'Content-Disposition': `attachment; filename="vorlage.${row.ext}"; filename*=UTF-8''${encoded}`,
      'Cache-Control': 'private, no-cache',
    });
  });

  return r;
}

/** Wird nach /api/admin eingehängt, dessen Rollenprüfung zuerst greift. */
export function templateAdminRoutes(ctx: Ctx): Hono<AppEnv> {
  const r = new Hono<AppEnv>();
  const clearStandard = (db: Sql, kind: Kind) => db.run('UPDATE office_templates SET standard = 0 WHERE kind = ?', kind);

  r.post('/', bodyLimit({ maxSize: TEMPLATE_LIMITS.fileBytes, onError: (c) => c.json(errorBody(TOO_BIG), 413) }), async (c) => {
    const filename = c.req.query('name') ?? '';
    const bytes = Buffer.from(await c.req.arrayBuffer());
    const checked = await checkTemplate(filename, bytes);
    if (typeof checked === 'string') return c.json(errorBody(checked), 400);
    const name = templateName(filename.slice(0, filename.lastIndexOf('.')));
    if (!name) return c.json(errorBody('Der Dateiname ist leer oder ungültig.'), 400);
    const { kind, ext } = checked;
    // Prüfen und Schreiben als Einheit, damit sich gleichzeitige Uploads nicht überschneiden
    return ctx.db.tx(async (t) => {
      const old = await t.get<{ id: string }>('SELECT id FROM office_templates WHERE kind = ? AND name = ?', kind, name);
      if (old) {
        await t.run('UPDATE office_templates SET ext = ?, size = ?, data = ?, updated = ? WHERE id = ?', ext, bytes.length, bytes, Date.now(), old.id);
        return c.json(toTemplate((await find(t, old.id))!));
      }
      const count = (await t.get<{ n: number; same: number }>('SELECT COUNT(*) AS n, COALESCE(SUM(CASE WHEN kind = ? THEN 1 ELSE 0 END), 0) AS same FROM office_templates', kind))!;
      if (count.n >= TEMPLATE_LIMITS.count) return c.json(errorBody(`Es sind höchstens ${TEMPLATE_LIMITS.count} Vorlagen möglich. Lösch zuerst eine.`), 409);
      const id = randomUUID();
      await t.run(
        'INSERT INTO office_templates(id,name,kind,ext,description,standard,size,data,updated) VALUES(?,?,?,?,?,?,?,?,?)',
        id,
        name,
        kind,
        ext,
        '',
        count.same ? 0 : 1,
        bytes.length,
        bytes,
        Date.now(),
      );
      return c.json(toTemplate((await find(t, id))!), 201);
    }, 'vorlagen');
  });

  r.patch('/:id', bodyLimit({ maxSize: 8 * 1024, onError: (c) => c.json(errorBody('Die Anfrage ist zu groß.'), 413) }), async (c) => {
    const b: any = await c.req.json().catch(() => null);
    if (!b || typeof b !== 'object') return c.json(errorBody('Ungültiges JSON.'), 400);
    return ctx.db.tx(async (t) => {
      const row = await find(t, c.req.param('id'));
      if (!row) return c.json(errorBody('Vorlage nicht gefunden.', 'not_found'), 404);

      let { name, description } = row;
      if (b.name !== undefined) {
        name = typeof b.name === 'string' ? templateName(b.name) : '';
        if (!name) return c.json(errorBody('"name" darf nicht leer sein.'), 400);
        if (await t.get('SELECT 1 FROM office_templates WHERE kind = ? AND name = ? AND id <> ?', row.kind, name, row.id)) {
          return c.json(errorBody('Eine Vorlage mit diesem Namen gibt es schon.'), 409);
        }
      }
      if (b.description !== undefined) {
        if (typeof b.description !== 'string' || b.description.length > TEMPLATE_LIMITS.descriptionChars) {
          return c.json(errorBody(`"description" muss Text bis ${TEMPLATE_LIMITS.descriptionChars} Zeichen sein.`), 400);
        }
        description = b.description.replace(/\s+/g, ' ').replace(INVISIBLE, '').trim();
      }
      if (b.standard !== undefined && typeof b.standard !== 'boolean') return c.json(errorBody('"standard" muss true oder false sein.'), 400);

      if (b.standard === true) await clearStandard(t, row.kind);
      await t.run('UPDATE office_templates SET name = ?, description = ?, standard = ? WHERE id = ?', name, description, (b.standard ?? !!row.standard) ? 1 : 0, row.id);
      return c.json(toTemplate((await find(t, row.id))!));
    }, 'vorlagen');
  });

  r.delete('/:id', async (c) => {
    const done = await ctx.db.run('DELETE FROM office_templates WHERE id = ?', c.req.param('id'));
    return done.changes ? c.json({ ok: true }) : c.json(errorBody('Vorlage nicht gefunden.', 'not_found'), 404);
  });

  return r;
}
