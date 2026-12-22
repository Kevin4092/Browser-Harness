/**
 * Arbeiten im geöffneten Dokument: Skripte für den Office-Editor (Euro-Office, Document Builder API) und das Werkzeug OfficeScript.
 */
import { errorResult, type OfficeEditSpec, type Tool } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { diffLines } from 'diff';

export type LiveKind = 'docx' | 'xlsx' | 'pptx';

export const liveKind = (path: string): LiveKind | null => {
  const e = extname(path).toLowerCase();
  return e === 'docx' || e === 'xlsx' || e === 'pptx' ? e : null;
};

/** Im Skript nicht sichtbar. Der eigentliche Schutz gegen Abfluss ist die Richtlinie (CSP) des Editors; das hier hält Versehen ab. */
const HIDDEN = [
  'window', 'self', 'globalThis', 'top', 'parent', 'opener', 'frames', 'document', 'location', 'navigator', 'fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource', 'RTCPeerConnection', 'WebTransport',
  'Worker', 'SharedWorker', 'Image', 'open', 'postMessage', 'indexedDB', 'localStorage', 'sessionStorage', 'caches', 'setTimeout', 'setInterval', 'Asc', 'AscCommon', 'AscDesktopEditor', 'editor', 'Common', '$', 'jQuery', 'require',
];

/** Kurze Wege für häufige Aufgaben (im Skript: bh.…), damit auch kleinere Modelle ohne Umwege zum Ziel kommen. Maße in cm, Schriftgrößen in pt. */
const HELPERS: Record<LiveKind, string> = {
  docx: `{
    outline: function () { var d = Api.GetDocument(), o = []; for (var i = 0; i < d.GetElementsCount(); i++) { var e = d.GetElement(i), t = e.GetClassType(); o.push(i + ' ' + t + (t === 'paragraph' ? ' [' + (e.GetStyle() ? e.GetStyle().GetName() : '') + '] ' + e.GetText().trim() : '')); } return o.join('\\n'); },
    font: function (name) { var d = Api.GetDocument(); d.GetDefaultTextPr().SetFontFamily(name); d.GetAllStyles().forEach(function (s) { if (s.GetTextPr) s.GetTextPr().SetFontFamily(name); }); d.GetAllParagraphs().forEach(function (p) { p.SetFontFamily(name); }); },
    paragraph: function (text, style, at) { var d = Api.GetDocument(), p = Api.CreateParagraph(); p.AddText(text); if (style) { var s = d.GetStyle(style); if (!s || s.GetName().toLowerCase() !== style.toLowerCase()) throw new Error('Formatvorlage „' + style + '“ gibt es nicht. Vorhanden: ' + d.GetAllStyles().filter(function (x) { return !x.GetType || x.GetType() === 'paragraph'; }).map(function (x) { return x.GetName(); }).slice(0, 40).join(', ')); p.SetStyle(s); } if (at === undefined) d.Push(p); else d.AddElement(at, p); return p; },
    table: function (rows, at) { var d = Api.GetDocument(), t = Api.CreateTable(rows[0].length, rows.length); t.SetWidth('percent', 100); var s = d.GetStyle('Table Grid'); if (s) t.SetStyle(s); rows.forEach(function (r, i) { r.forEach(function (v, j) { var p = t.GetCell(i, j).GetContent().GetElement(0); p.AddText(String(v)); if (!i) p.SetBold(true); }); }); if (at === undefined) d.Push(t); else d.AddElement(at, t); return t; }
  }`,
  xlsx: `{
    font: function (name) { Api.GetSheets().forEach(function (s) { s.GetUsedRange().SetFontName(name); }); },
    chart: function (range, type, title, col, row, w, h) { var s = Api.GetActiveSheet(); if (range.indexOf('!') < 0) range = "'" + s.GetName().replace(/'/g, "''") + "'!" + range; var m = range.lastIndexOf('!'); range = range.slice(0, m + 1) + range.slice(m + 1).replace(/\\$/g, '').replace(/([A-Z]+)([0-9]+)/g, '$$$1$$$2'); var c = s.AddChart(range, false, type || 'bar', 2, (w || 14) * 360000, (h || 8) * 360000, col === undefined ? 5 : col, 0, row === undefined ? 1 : row, 0); if (!c) throw new Error('Diagramm nicht möglich, Bereich prüfen'); if (title) c.SetTitle(title, 13); return c; }
  }`,
  pptx: `{
    outline: function () { var p = Api.GetPresentation(), o = [], cm = function (v) { return Math.round(v / 36000) / 10; }; for (var i = 0; i < p.GetSlidesCount(); i++) p.GetSlideByIndex(i).GetAllDrawings().forEach(function (s, k) { var c = s.GetDocContent && s.GetDocContent(); o.push({ slide: i, shape: k, type: s.GetClassType(), x: cm(s.GetPosX()), y: cm(s.GetPosY()), w: cm(s.GetWidth()), h: cm(s.GetHeight()), text: c ? c.GetText().trim() : undefined }); }); return { width: cm(p.GetWidth()), height: cm(p.GetHeight()), shapes: o }; },
    font: function (name) { var p = Api.GetPresentation(); for (var i = 0; i < p.GetSlidesCount(); i++) { p.GetSlideByIndex(i).GetAllShapes().forEach(function (s) { var c = s.GetDocContent(); if (c) c.GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); p.GetSlideByIndex(i).GetAllTables().forEach(function (t) { for (var r = 0; r < t.GetRowsCount(); r++) for (var k = 0; k < t.GetRow(r).GetCellsCount(); k++) t.GetRow(r).GetCell(k).GetContent().GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); } },
    text: function (shape, lines) { var c = shape.GetDocContent(), f = c.GetElement(0); lines = [].concat(lines); while (c.GetElementsCount() > lines.length) c.RemoveElement(c.GetElementsCount() - 1); lines.forEach(function (t, i) { var q = i < c.GetElementsCount() ? c.GetElement(i) : null; if (!q) { q = f.Copy(); c.Push(q); } var r = null; for (var k = q.GetElementsCount() - 1; k >= 0; k--) { var e = q.GetElement(k); if (e.GetClassType() === 'run') { if (r) r.Delete(); r = e; } } if (r) { r.ClearContent(); r.AddText(t); } else q.AddText(t); }); },
    addSlide: function (like, title, bullets) { var p = Api.GetPresentation(), src = p.GetSlideByIndex(like || 0), n = src.Duplicate(), self = this; n.MoveTo(p.GetSlidesCount() - 1); n = p.GetSlideByIndex(p.GetSlidesCount() - 1); var sh = n.GetAllShapes().filter(function (s) { return s.GetDocContent(); }).sort(function (a, b) { return a.GetPosY() - b.GetPosY(); }); n.GetAllDrawings().forEach(function (d) { if (d.GetClassType() !== 'shape') d.Delete(); }); if (sh[0]) self.text(sh[0], title); sh.slice(1).forEach(function (s, i) { if (i === 0 && bullets && bullets.length) self.text(s, bullets); else s.Delete(); }); var np = n.GetNotesPage && n.GetNotesPage(), nb = np && np.GetBodyShape && np.GetBodyShape(); if (nb) self.text(nb, ''); return n; },
    textbox: function (slide, text, x, y, w, h, pt) { var s = Api.CreateShape('rect', w * 360000, h * 360000, Api.CreateNoFill(), Api.CreateStroke(0, Api.CreateNoFill())); s.SetPosition(x * 360000, y * 360000); var q = s.GetDocContent().GetElement(0); q.AddText(text); q.SetFontSize((pt || 18) * 2); q.SetColor(0, 0, 0); q.SetJc('left'); s.SetVerticalTextAlign('top'); slide.AddObject(s); return s; },
    chart: function (slide, type, categories, series, x, y, w, h, title) { var names = Object.keys(series), c = Api.CreateChart(type || 'bar', names.map(function (k) { return series[k]; }), names, categories, w * 360000, h * 360000, 24); c.SetPosition(x * 360000, y * 360000); if (title) c.SetTitle(title, 14); slide.AddObject(c); return c; }
  }`,
};

/**
 * Verpackt ein Skript: Rückgabe als JSON {ok} oder {error}. Bei einem Syntaxfehler kommt vom Editor gar nichts zurück.
 * In Excel gelten währenddessen Punkt und Komma wie im Englischen; sonst würde 150.5 stillschweigend zu Text.
 */
export function wrapScript(code: string, kind: LiveKind, { helpers = false, readOnly = false } = {}): string {
  // Englische Schreibweise für Zahlen und Formeln. Excel hält schon das Umstellen für eine Änderung, deshalb beim reinen Mitlesen ohne.
  const cell = kind === 'xlsx' && !readOnly;
  // Der Editor lehnt jedes Skript mit „import “ ab, auch wenn das Wort nur in einem Text steht
  code = code.replace(/\bimport(?=[\s(])/g, 'impor\\u0074');
  return `(function(${HIDDEN.join(',')}){${cell ? 'var __l=Api.GetLocale();Api.SetLocale(1033);' : ''}try{${helpers ? `var bh=${HELPERS[kind]};` : ''}var __r=(function(){\n${code}\n})();if(__r&&__r.GetClassType)__r=null;return JSON.stringify({ok:__r===undefined?null:__r})}catch(e){return JSON.stringify({error:String(e&&e.message||e)})}${cell ? 'finally{Api.SetLocale(__l)}' : ''}})()`;
}

/** Ergebnis aus wrapScript lesen */
export function readScriptResult(raw: unknown): { value?: unknown; error?: string } {
  if (typeof raw !== 'string') return { error: 'Das Skript lief nicht. Meist ist es ein Syntaxfehler (Klammern, Anführungszeichen); sonst ist im Editor gerade ein Dialog offen.' };
  try {
    const r = JSON.parse(raw) as { ok?: unknown; error?: string };
    return r.error !== undefined ? { error: r.error } : { value: r.ok };
  } catch {
    return { error: 'Das Ergebnis des Skripts war nicht lesbar.' };
  }
}

const WORD_EDIT = `
var d = Api.GetDocument(), track = d.IsTrackRevisions();
d.SetTrackRevisions(!!S.track);
try {
  (S.replacements || []).forEach(function (r) {
    var n = d.Search(r.find, true).length, had = d.Search(r.replace, true).length;
    if (!n || (!r.all && n > 1)) throw new Error('Fundstelle nicht eindeutig');
    d.SearchAndReplace({ searchString: r.find, replaceString: r.replace, matchCase: true });
    if (r.replace && d.Search(r.replace, true).length <= had - (r.find.indexOf(r.replace) >= 0 ? n : 0) && r.find !== r.replace) throw new Error('Ersetzen ohne Wirkung');
  });
  (S.comments || []).forEach(function (c) {
    var f = d.Search(c.find, true);
    if (!f.length || !f[0].AddComment(c.text, S.author)) throw new Error('Kommentar nicht möglich');
  });
} finally { d.SetTrackRevisions(track); }
return true;`;

const CELL_EDIT = `
S.cells.forEach(function (c) {
  var s = c.sheet ? Api.GetSheet(c.sheet) : Api.GetSheets()[0];
  if (!s) throw new Error('Blatt fehlt');
  var r = s.GetRange(c.cell), v = c.value;
  if (v === null || v === undefined || v === '') r.ClearContents();
  else if (typeof v === 'boolean') r.SetValue(v ? '=TRUE()' : '=FALSE()');
  else if (typeof v === 'number' || v.charAt(0) === '=') r.SetValue(v);
  else r.SetValue(r.GetNumberFormat() === '@' ? v : "'" + v);
});
return true;`;

// Text absatzweise über die Läufe ersetzen, damit die Formatierung der Fundstelle bleibt
const SLIDE_EDIT = `
var p = Api.GetPresentation();
function paragraphs(slide) {
  var out = [];
  function add(c) { if (c) for (var i = 0; i < c.GetElementsCount(); i++) { var e = c.GetElement(i); if (e.GetClassType() === 'paragraph') out.push(e); } }
  slide.GetAllShapes().forEach(function (s) { add(s.GetDocContent()); });
  slide.GetAllTables().forEach(function (t) { for (var i = 0; i < t.GetRowsCount(); i++) { var row = t.GetRow(i); for (var j = 0; j < row.GetCellsCount(); j++) add(row.GetCell(j).GetContent()); } });
  var n = slide.GetNotesPage && slide.GetNotesPage(), b = n && n.GetBodyShape && n.GetBodyShape();
  if (b) add(b.GetDocContent());
  return out;
}
S.replacements.forEach(function (r) {
  var hits = 0;
  for (var i = 0; i < p.GetSlidesCount(); i++) {
    if (r.slide && r.slide !== i + 1) continue;
    paragraphs(p.GetSlideByIndex(i)).forEach(function (par) {
      var runs = [], text = '';
      for (var k = 0; k < par.GetElementsCount(); k++) {
        var e = par.GetElement(k);
        if (e.GetClassType() !== 'run') { text += '\\u0000'; continue; }
        var t = e.GetText().replace(/[\\r\\n]+$/, '');
        runs.push({ run: e, from: text.length, text: t, next: t });
        text += t;
      }
      var at = [], pos = text.indexOf(r.find);
      while (pos >= 0) { at.push(pos); pos = text.indexOf(r.find, pos + r.find.length); }
      hits += at.length;
      at.reverse().forEach(function (a) {
        var end = a + r.find.length, put = false;
        runs.forEach(function (x) {
          var f = Math.max(a, x.from), u = Math.min(end, x.from + x.text.length);
          if (f >= u) return;
          x.next = x.next.slice(0, f - x.from) + (put ? '' : r.replace) + x.next.slice(u - x.from);
          put = true;
        });
      });
      runs.forEach(function (x) { if (x.next !== x.text) { x.run.ClearContent(); x.run.AddText(x.next); } });
    });
  }
  if (!hits || (hits > 1 && !r.all)) throw new Error('Fundstelle nicht eindeutig');
});
return true;`;

/** Dieselbe Änderung wie OfficeEdit, aber im geöffneten Dokument; null, wenn sie sich so nicht sicher abbilden lässt */
export function editScript(kind: LiveKind, spec: OfficeEditSpec): string | null {
  // ^ und Umbrüche haben in der Suche des Editors eine eigene Bedeutung
  const texts = [...(spec.replacements ?? []).flatMap((r) => [r.find, r.replace]), ...(spec.comments ?? []).map((c) => c.find)];
  if (texts.some((t) => /[\n\r\t^]/.test(t)) || (kind === 'docx' && texts.some((t) => t.length > 250))) return null;
  const data = { replacements: spec.replacements, comments: spec.comments, track: spec.trackChanges, cells: spec.cells?.map((c) => ({ ...c, value: c.formula ? `=${c.formula.replace(/^=/, '')}` : c.value })), author: spec.author || 'Browser Harness' };
  return `var S = ${JSON.stringify(data)};${kind === 'docx' ? WORD_EDIT : kind === 'xlsx' ? CELL_EDIT : SLIDE_EDIT}`;
}

/** Liefert, was der Nutzer gerade markiert hat: {where, text} */
export function selectionScript(kind: LiveKind): string {
  if (kind === 'docx') return `var r = Api.GetDocument().GetRangeBySelect(); var t = r ? r.GetText() : ''; return t.trim() ? { where: '', text: t.slice(0, 4000) } : null;`;
  if (kind === 'xlsx')
    return `var r = Api.GetSelection(), a = r.GetAddress(false, false); var small = r.GetCount() <= 400; var v = small ? r.GetValue() : null;
var t = !v ? '' : typeof v === 'string' ? v : v.map(function (x) { return x.join('\\t'); }).join('\\n');
return { where: 'Blatt ' + Api.GetActiveSheet().GetName() + ', ' + a, text: t.slice(0, 4000), single: a.indexOf(':') < 0 };`;
  return `var p = Api.GetPresentation(); return { where: 'Folie ' + (p.GetCurSlideIndex() + 1), text: '', single: true };`;
}

interface OfficeScriptInput {
  path: string;
  code: string;
  description?: string;
}

export const OfficeScriptTool: Tool<OfficeScriptInput> = {
  name: 'OfficeScript',
  label: 'Im Dokument arbeiten',
  kind: 'write',
  description: `Arbeitet live im Office-Editor neben dem Chat an einer .docx-, .xlsx- oder .pptx-Datei: JavaScript mit der Document-Builder-API (globales Objekt Api). Der Nutzer sieht die Änderung sofort und kann sie mit Strg+Z zurücknehmen; gespeichert wird von selbst. Nutze es für alles, was OfficeEdit nicht kann: neue Absätze, Tabellen, Diagramme, Formatierung, Zeilen, Folien. Für reines Ersetzen von Text oder Zellwerten nimm OfficeEdit. Nimm für bestehende Office-Dateien nicht Python. Lies die Datei vorher mit Read.
Der Code ist ein Funktionsrumpf, synchron, ohne import und ohne Netz. Mit return gibst du Werte zurück, z. B. um erst etwas nachzusehen. Farben als Api.CreateColorFromRGB(r,g,b) in Excel, sonst SetColor(r,g,b). Längen in PowerPoint/Diagrammen in EMU (1 cm = 360000), Schriftgröße in Word/PowerPoint in halben Punkt (24 = 12 pt), in Excel in Punkt.
Nimm zuerst die Helfer bh.… (Maße in cm, Schrift in pt), sonst die API.
Word:
  return bh.outline() // Übersicht mit Positionen und Formatvorlagen
  bh.paragraph("§ 4 Schluss", "Heading 2"); bh.paragraph("Text"); bh.table([["Artikel","Preis"],["Schraube","0,45 €"]]); // ans Ende, mit Position als letztem Wert dort; bh.font("Montserrat") für das ganze Dokument
  var d = Api.GetDocument(); var p = Api.CreateParagraph(); p.AddText("Text"); d.Push(p);
  d.AddElement(3, p); // an Position 3; d.GetElementsCount(), d.GetElement(i).GetText(), d.RemoveElement(i)
  d.Search("Text", true)[0].SetBold(true); // auch SetColor, SetHighlight("yellow"), SetFontSize, SetFontFamily, AddComment(text, autor), Delete
  d.SetTrackRevisions(true) schaltet die Änderungsverfolgung ein (am Ende wieder aus).
Excel:
  bh.chart("A1:B5", "bar", "Umsatz", 4, 1); /* Bereich, Typ bar|line|pie|area|scatter, Titel, Spalte und Zeile der Ecke ab 0 */ bh.font("Montserrat");
  var s = Api.GetActiveSheet(); /* oder Api.GetSheet("Name"), Api.AddSheet("Neu") */ s.GetRange("B2").SetValue(12.5); s.GetRange("B9").SetValue("=SUM(B2:B8)"); s.GetRange("A1:C2").SetValue([["a","b",1],["c","d",2]]);
  s.GetRange("A1:C1").SetBold(true); .SetFillColor(farbe); .SetNumberFormat("#,##0.00 €"); .SetAlignHorizontal("center"); s.GetRange("A5:C5").Insert("down"); .Delete("up"); s.SetColumnWidth(0, 20); s.GetUsedRange().GetValue()
PowerPoint (Folien und Formen ab 0):
  return bh.outline() // alle Formen mit Text, Lage und Größe
  bh.font("Montserrat"); // alle Folien
  var n = bh.addSlide(1, "Titel", ["Punkt eins", "Punkt zwei"]); // neue Folie am Ende im Stil von Folie 1; ohne Punkte bleibt nur der Titel
  bh.chart(n, "bar", ["Q1","Q2"], {"Umsatz": [120, 140]}, 2, 4.5, 21, 12); /* x, y, Breite, Höhe */ bh.textbox(n, "Text", 2, 17, 10, 1, 14);
  bh.text(form, ["Zeile 1", "Zeile 2"]) ersetzt den Text einer Form, Gestaltung bleibt.
  var f = Api.GetPresentation().GetSlideByIndex(0); f.GetAllShapes()[0].GetDocContent().GetElement(0).SetBold(true); f.Duplicate(); f.MoveTo(2); f.Delete(); form.SetPosition(x, y); form.SetSize(b, h); // EMU`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Die .docx-, .xlsx- oder .pptx-Datei; sie wird bei Bedarf geöffnet' },
      code: { type: 'string', description: 'JavaScript mit der Document-Builder-API' },
      description: { type: 'string', description: 'Was sich ändert, in wenigen Worten auf Deutsch' },
    },
    required: ['path', 'code'],
  },
  isEnabled: ({ services, isSubagent }) => !!services.liveOffice && !isSubagent,
  paths: (i) => [i.path],
  title: (i) => i.description || basename(i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    if (!liveKind(p)) return 'OfficeScript arbeitet nur mit .docx-, .xlsx- und .pptx-Dateien.';
    if (!(await ctx.fs.stat(p))) return `${p} gibt es nicht. Neue Dokumente erstellt CreateDocument.`;
    if (!ctx.workspace.wasRead(p)) return `Lies ${p} zuerst mit Read, bevor du die Datei änderst.`;
    return ctx.workspace.staleReason(p);
  },
  preview: async (i) => ({ type: 'code', language: 'javascript', code: i.code, description: i.description }),
  async run(i, ctx) {
    const p = normalizePath(i.path);
    const text = async (b: Uint8Array) => (await ctx.services.documents!.extract(b, p, { maxChars: 400_000 })).text;
    const before = await text(await ctx.fs.readFile(p));
    const r = await ctx.services.liveOffice!.run(p, wrapScript(i.code, liveKind(p)!, { helpers: true }), { open: true });
    if (!r) return errorResult(`Der Office-Editor konnte ${p} nicht öffnen. Nutze OfficeEdit oder Python.`);
    const { value, error } = readScriptResult(r.result);
    const after = r.bytes ? await text(r.bytes) : before;
    const changed = diffLines(before, after)
      .filter((c) => c.added || c.removed)
      .map((c) => c.value.replace(/\n$/, '').replace(/^/gm, c.added ? '+ ' : '- '))
      .join('\n');
    const out: string[] = [];
    if (error) out.push(`Fehler im Skript: ${error}`, ...(r.bytes ? ['Was davor lief, steht schon im Dokument.'] : []));
    if (value !== null && value !== undefined) out.push(`Rückgabe: ${(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 20_000)}`);
    if (r.bytes) out.push(changed ? `${p} geändert und gespeichert. Textänderungen:\n${changed.slice(0, 6000)}` : `${p} geändert und gespeichert (nur Gestaltung oder Objekte, kein Text).`);
    else if (!error) out.push('Am Dokument hat sich nichts geändert.');
    return { content: out.join('\n'), isError: !!error || undefined, ...(changed ? { display: { type: 'diff' as const, path: p, before, after } } : {}) };
  },
};
