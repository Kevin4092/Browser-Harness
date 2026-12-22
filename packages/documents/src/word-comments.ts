/** Word-Kommentare lesen und an Textstellen anfügen. Der Text des Dokuments bleibt dabei unverändert. */
import type { ExtractedDocument, OfficeEditResult } from '@bh/agent-core';
import JSZip from 'jszip';
import { byTag, childEls, type El, findAll, firstChild, paragraphText, parse, segments, serialize, setText, short, stripMarkdown, W } from './edit-office.js';

const PART = 'word/comments.xml';
const REL_TYPE = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments';
const CONTENT_TYPE = 'application/vnd.openxmlformats-officedocument.wordprocessingml.comments+xml';

type Comment = NonNullable<ExtractedDocument['comments']>[number];

const plain = (el: El) => byTag(el, W, 'p').map(paragraphText).join('\n').trim();

export async function readComments(bytes: Uint8Array): Promise<Comment[]> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file(PART)?.async('string');
  const main = await zip.file('word/document.xml')?.async('string');
  if (!xml || !main) return [];
  // Text zwischen Anfangs- und Endmarke in Dokumentreihenfolge einsammeln
  const quotes = new Map<string, string>();
  const open = new Set<string>();
  for (const el of Array.from(parse(main).getElementsByTagNameNS(W, '*') as unknown as ArrayLike<El>)) {
    const id = el.getAttributeNS(W, 'id') ?? '';
    if (el.localName === 'commentRangeStart') open.add(id);
    else if (el.localName === 'commentRangeEnd') open.delete(id);
    else if (open.size && (el.localName === 't' || el.localName === 'p')) {
      const add = el.localName === 't' ? (el.textContent ?? '') : ' ';
      for (const o of open) quotes.set(o, (quotes.get(o) ?? '') + add);
    }
  }
  return byTag(parse(xml), W, 'comment').map((c) => ({
    author: c.getAttributeNS(W, 'author') || 'Unbekannt',
    ...(c.getAttributeNS(W, 'date') ? { date: c.getAttributeNS(W, 'date')!.slice(0, 10) } : {}),
    quote: (quotes.get(c.getAttributeNS(W, 'id') ?? '') ?? '').trim(),
    text: plain(c),
  }));
}

/** Teilt den Run an der Textposition `at`, sodass dort eine Run-Grenze liegt; liefert den Run, der bei `at` beginnt. */
function runStartingAt(doc: Document, p: El, at: number): El {
  const seg = segments(p).find((s) => s.len && s.start <= at && at < s.start + s.len)!;
  const run = seg.t.parentNode as El;
  if (run.namespaceURI !== W || run.localName !== 'r') throw new Error('Unerwarteter Aufbau im Word-Dokument.');
  const rPr = firstChild(run, W, 'rPr');
  const kids = childEls(run).filter((c) => c !== rPr);
  const idx = kids.indexOf(seg.t);
  const cut = at - seg.start;
  if (!cut && idx === 0) return run;
  const left = doc.createElementNS(W, 'w:r') as El;
  if (rPr) left.appendChild(rPr.cloneNode(true));
  for (const k of kids.slice(0, idx)) left.appendChild(k);
  if (cut) {
    const text = seg.t.textContent ?? '';
    const t = doc.createElementNS(W, 'w:t') as El;
    setText(doc, t, text.slice(0, cut));
    left.appendChild(t);
    setText(doc, seg.t, text.slice(cut));
  }
  run.parentNode!.insertBefore(left, run);
  return run;
}

function commentEl(doc: Document, id: string, author: string, date: string, text: string): El {
  const w = (name: string, attrs: Record<string, string> = {}) => {
    const el = doc.createElementNS(W, `w:${name}`) as El;
    for (const [k, v] of Object.entries(attrs)) el.setAttributeNS(W, `w:${k}`, v);
    return el;
  };
  const c = w('comment', { id, author, date, initials: author.split(/[\s-]+/).map((x) => x[0]).join('').slice(0, 3) });
  for (const line of text.split(/\r?\n/)) {
    const p = w('p');
    const r = w('r');
    const t = w('t');
    setText(doc, t, line);
    r.appendChild(t);
    p.appendChild(r);
    c.appendChild(p);
  }
  return c;
}

/** Meldet die neue Datei in den Inhaltstypen und Verknüpfungen an */
async function register(zip: JSZip): Promise<void> {
  const types = await zip.file('[Content_Types].xml')!.async('string');
  if (!types.includes('/word/comments.xml')) zip.file('[Content_Types].xml', types.replace('</Types>', `<Override PartName="/word/comments.xml" ContentType="${CONTENT_TYPE}"/></Types>`));
  const relPath = 'word/_rels/document.xml.rels';
  const rels = (await zip.file(relPath)?.async('string')) ?? '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"></Relationships>';
  if (rels.includes(`"${REL_TYPE}"`)) return;
  const rel = `<Relationship Id="rIdBhComments" Type="${REL_TYPE}" Target="comments.xml"/>`;
  zip.file(relPath, /<Relationships\b[^>]*\/>/.test(rels) ? rels.replace(/(<Relationships\b[^>]*)\/>/, `$1>${rel}</Relationships>`) : rels.replace('</Relationships>', `${rel}</Relationships>`));
}

export async function addComments(zip: JSZip, doc: Document, notes: { find: string; text: string }[], author: string): Promise<OfficeEditResult['changes']> {
  const xml = await zip.file(PART)?.async('string');
  const comments = parse(xml ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:comments xmlns:w="${W}"/>`);
  let id = Math.max(-1, ...byTag(comments, W, 'comment').map((c) => Number(c.getAttributeNS(W, 'id')) || 0)) + 1;
  const date = new Date().toISOString().replace(/\.\d+Z$/, 'Z');
  const changes: OfficeEditResult['changes'] = [];
  const paras = byTag(doc, W, 'p');

  for (const n of notes) {
    if (!n.find?.trim() || !n.text?.trim()) throw new Error('Jeder Kommentar braucht find (Textstelle) und text.');
    const search = (f: string) => paras.flatMap((p, i) => findAll(paragraphText(p), f).map((at) => ({ p, i, at, len: f.length })));
    let hits = search(n.find);
    if (!hits.length) hits = search(stripMarkdown(n.find));
    if (!hits.length) throw new Error(`„${short(n.find)}“ steht nicht im Text des Dokuments. Kopiere die Stelle genau so, wie Read sie zeigt, und nur aus einem Absatz.`);
    if (hits.length > 1) throw new Error(`„${short(n.find)}“ kommt ${hits.length}-mal vor. Gib mehr umgebenden Text an.`);
    const { p, i, at, len } = hits[0]!;
    const mark = (name: string) => {
      const el = doc.createElementNS(W, `w:${name}`) as El;
      el.setAttributeNS(W, 'w:id', String(id));
      return el;
    };
    const text = paragraphText(p);
    // Erst das Ende teilen, dann den Anfang: so bleiben die Positionen gültig
    const after = at + len < text.length ? runStartingAt(doc, p, at + len) : undefined;
    const first = runStartingAt(doc, p, at);
    const last = segments(p).filter((s) => s.len && s.start < at + len).pop()!.t.parentNode as El;
    first.parentNode!.insertBefore(mark('commentRangeStart'), first);
    const ref = doc.createElementNS(W, 'w:r') as El;
    ref.appendChild(mark('commentReference'));
    const [parent, before] = after ? [after.parentNode!, after as Node] : [last.parentNode!, last.nextSibling];
    parent.insertBefore(mark('commentRangeEnd'), before);
    parent.insertBefore(ref, before);
    comments.documentElement.appendChild(commentEl(comments, String(id), author, date, n.text));
    changes.push({ where: `Kommentar zu Absatz ${i + 1}`, before: text, after: `${text}\n[Kommentar zu „${short(text.slice(at, at + len))}“: ${n.text}]` });
    id++;
  }
  zip.file(PART, serialize(comments));
  await register(zip);
  return changes;
}
