/**
 * Arbeiten im geöffneten Dokument: Skripte für den Office-Editor (Euro-Office, Document Builder API) und das Werkzeug OfficeScript.
 */
import { errorResult, type OfficeEditSpec, type Tool, type ToolContext, wordHunks } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { diffLines } from 'diff';
import { deckProblems, lookAt, rangeText } from './office-look.js';
import { loadImages } from './slides.js';
import { bytesToBase64 } from './util.js';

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

/**
 * Farben überall als "#RRGGBB" zulassen. Ohne das nimmt der Editor Zahlen und Farbobjekte an den falschen Stellen
 * kommentarlos hin und färbt schwarz; ein abgelehnter Hintergrund bliebe unbemerkt.
 */
const COLORS = `(function(){
  Api.__bhSheet = null;
  if (Api.__bh || typeof Api.CreateRGBColor !== 'function') return;
  Api.__bh = true;
  var rgb = function (v) {
    if (v && v.__rgb) return v.__rgb;
    if (typeof v === 'string') { var m = /^#?([0-9a-f]{6})$/i.exec(v.trim()); if (!m) throw new Error('Farbe „' + v + '“ gibt es nicht. Schreib sie als "#RRGGBB".'); v = parseInt(m[1], 16); }
    return typeof v === 'number' ? [v >> 16 & 255, v >> 8 & 255, v & 255] : null;
  };
  var mark = function (o, r, g, b) { if (o) o.__rgb = [r, g, b]; return o; };
  var make = Api.CreateRGBColor, solid = Api.CreateSolidFill, cell = Api.CreateColorFromRGB;
  Api.CreateRGBColor = function (r, g, b) { return mark(make.call(Api, r, g, b), r, g, b); };
  var fill = function (v) { if (v && v.GetClassType && v.GetClassType() === 'fill') return v; var c = rgb(v); return c ? solid.call(Api, make.call(Api, c[0], c[1], c[2])) : v && v.GetClassType ? solid.call(Api, v) : v; };
  if (solid) Api.CreateSolidFill = fill;
  if (cell) Api.CreateColorFromRGB = function (r, g, b) { return mark(cell.call(Api, r, g, b), r, g, b); };
  else Api.CreateColorFromRGB = Api.CreateRGBColor;
  var wrap = function (p, n, f) { var o = p && p[n]; if (typeof o !== 'function' || o.__bh) return; p[n] = function () { return f(o, this, [].slice.call(arguments)); }; p[n].__bh = true; };
  var one = function (o, self, a) { var c = a.length === 1 && rgb(a[0]); return o.apply(self, c || a); };
  var paint = function (n) { return function (o, self, a) { a[0] = fill(a[0]); var r = o.apply(self, a); if (r === false) throw new Error(n + ' hat nicht geklappt. Gib die Farbe als "#RRGGBB" an.'); return r; }; };
  ['CreateShape', 'CreateStroke'].forEach(function (n) { wrap(Api, n, function (o, self, a) { for (var i = 1; i < a.length; i++) if (typeof a[i] === 'string') a[i] = fill(a[i]); return o.apply(self, a); }); });
  var B = typeof AscBuilder === 'undefined' ? {} : AscBuilder;
  for (var k in B) { var p = B[k] && B[k].prototype; if (!p) continue; wrap(p, 'SetColor', one); ['SetFill', 'SetTextFill', 'SetBackground'].forEach(function (n) { wrap(p, n, paint(n)); }); }
  try { wrap(Object.getPrototypeOf(Api.GetPresentation().GetSlideByIndex(0)), 'SetBackground', paint('SetBackground')); } catch (e) {}
  /* In Präsentationen zählt der Editor in EMU; kleine Zahlen sind sicher cm */
  if (Api.GetPresentation) for (var k in B) { var q = B[k] && B[k].prototype; if (q) ['SetPosition', 'SetSize'].forEach(function (n) { wrap(q, n, function (o, self, a) { return o.apply(self, a.every(function (v) { return typeof v === 'number' && Math.abs(v) < 1000; }) ? a.map(function (v) { return Math.round(v * 360000); }) : a); }); }); }
  /* Naheliegende Namen, die Modelle erwarten, aber der Editor nicht kennt */
  var also = function (o, n, f) { if (o && !o[n]) o[n] = f; }, said = function () { var c = this.GetDocContent && this.GetDocContent(); return c ? c.GetText().trim() : ''; }, gone = function () { return this.Delete(); };
  ['ApiParagraph', 'ApiTable', 'ApiDrawing', 'ApiShape'].forEach(function (k) { if (B[k] && B[k].prototype.Delete) also(B[k].prototype, 'Remove', gone); });
  /* Word: Diese Aufrufe lehnt der Editor sonst kommentarlos ab. Vorlagen gehen auch mit Namen; „keine Liste“ entfernt Aufzählung und Einzug */
  if (B.ApiParagraph && B.ApiParaPr && Api.GetDocument && !Api.GetPresentation) (function () {
    var plain = function (o) { var q = o.Paragraph || (o.Parent && o.Parent.Paragraph); if (!q || !q.RemoveNumPr) throw new Error('Das ist kein Absatz.'); q.RemoveNumPr(); var a = o.Paragraph ? o : o.Parent, s = a.GetStyle && a.GetStyle(); if (s && /^(list (bullet|number|paragraph)|listenabsatz|aufzählungszeichen|listennummer)/i.test(s.GetName())) { var n = Api.GetDocument().GetStyle('Normal'); if (n) a.SetStyle(n); } return true; };
    var style = function (v) { if (typeof v !== 'string') return v; var q = v.toLowerCase(), l = Api.GetDocument().GetAllStyles().filter(function (x) { return !x.GetType || x.GetType() === 'paragraph'; }), s = l.filter(function (x) { return x.GetName().toLowerCase() === q; })[0]; if (!s) throw new Error('Formatvorlage „' + v + '“ gibt es nicht. Vorhanden: ' + l.map(function (x) { return x.GetName(); }).slice(0, 40).join(', ')); return s; };
    /* SetSpacing ist der Buchstabenabstand; mit {before, after, line} sind Absatz und Zeile gemeint (Zwanzigstel Punkt, 240 = einzeilig) */
    wrap(B.ApiParagraph.prototype, 'SetSpacing', function (o, self, a) { var v = a[0]; if (!v || typeof v !== 'object') return o.apply(self, a); if (v.before !== undefined) self.SetSpacingBefore(+v.before); if (v.after !== undefined) self.SetSpacingAfter(+v.after); if (v.line !== undefined) self.SetSpacingLine(+v.line, v.lineRule || 'auto'); return true; });
    [B.ApiParagraph.prototype, B.ApiParaPr.prototype].forEach(function (p) {
      wrap(p, 'SetStyle', function (o, self, a) { a[0] = style(a[0]); var r = o.apply(self, a), q = self.Paragraph || (self.Parent && self.Parent.Paragraph); if (q && q.RemoveNumPr && a[0] && /^(normal|standard)$/i.test(a[0].GetName())) q.RemoveNumPr(); return r; });
      ['SetNumbering', 'SetNumPr', 'SetBullet'].forEach(function (n) { wrap(p, n, function (o, self, a) { if (!a[0]) return plain(self); var r = o.apply(self, a); if (r === false || (n === 'SetBullet' && !a[0].Bullet)) throw new Error(n + ' hat nicht geklappt. Aufzählung: bh.format(absatz, {bullet: true}), keine: {bullet: false}.'); return r; }); });
    });
  })();
  if (Api.GetPresentation) try {
    if (B.ApiDrawing) also(B.ApiDrawing.prototype, 'GetText', said); if (B.ApiShape) also(B.ApiShape.prototype, 'GetText', said);
    var P = Api.GetPresentation(), all = function () { var o = []; for (var i = 0; i < P.GetSlidesCount(); i++) o.push(P.GetSlideByIndex(i)); return o; }, by = function (i) { return P.GetSlideByIndex(i); };
    [Object.getPrototypeOf(P), Api].forEach(function (o) { also(o, 'GetSlide', by); also(o, 'GetSlides', all); also(o, 'GetAllSlides', all); });
    var L = Object.getPrototypeOf(P.GetSlideByIndex(0)); also(L, 'GetShapes', function () { return this.GetAllShapes(); }); also(L, 'GetDrawings', function () { return this.GetAllDrawings(); });
  } catch (e) {}
  try { if (Api.GetSheets) {
    /* Das zuletzt geholte Blatt gilt, wenn ein Bereich keines nennt; AddSheet liefert im Editor von sich aus nichts zurück */
    wrap(Api, 'GetSheet', function (o, self, a) { var s = o.apply(self, a); if (s) Api.__bhSheet = s; return s; });
    wrap(Api, 'AddSheet', function (o, self, a) { var s = Api.GetSheet(a[0]); if (!s) { o.apply(self, a); s = Api.GetSheet(a[0]) || Api.GetActiveSheet(); } Api.__bhSheet = s; return s; });
    var W = Object.getPrototypeOf(Api.GetActiveSheet());
    wrap(W, 'AddChart', function (o, self, a) { if (typeof a[1] !== 'boolean') throw new Error('Diagramme legt bh.chart an: bh.chart("Blatt!A1:B5", "column", "Titel", Spalte, Zeile).'); var c = o.apply(self, a), P = c && Object.getPrototypeOf(c); if (P && !P.Delete) P.Delete = function () { this.Chart.deleteDrawingBase(); }; return c; });
    wrap(W, 'GetAllCharts', function (o, self, a) { var l = o.apply(self, a), P = l[0] && Object.getPrototypeOf(l[0]); if (P && !P.Delete) P.Delete = function () { this.Chart.deleteDrawingBase(); }; return l; });
  } } catch (e) {}
  try { var r = Object.getPrototypeOf(Api.GetActiveSheet().GetRange('A1')); ['SetFillColor', 'SetFontColor'].forEach(function (n) { wrap(r, n, function (o, self, a) { var c = rgb(a[0]); if (c) a[0] = cell.call(Api, c[0], c[1], c[2]); return o.apply(self, a); }); }); } catch (e) {}
})();`;

/** Für alle Arten: Methoden nachschlagen, Bild aus dem Ordner */
const COMMON = `methods: function (o) { var r = []; for (var k in o) if (/^[A-Z]/.test(k) && typeof o[k] === 'function') r.push(k); r.toJSON = function () { return this.join(' '); }; r.toString = r.toJSON; return r; },
    _near: function (name) { var seen = {}, words = function (n) { return n.replace(/([A-Z])/g, ' $1').toLowerCase().trim().split(' ').map(function (w) { return w.replace(/s$/, ''); }); }, want = words(name), add = function (o, from) { for (var k in o) if (/^[A-Z]/.test(k) && typeof o[k] === 'function' && (!seen[k] || !seen[k].from)) seen[k] = { from: from }; }; add(Api, 'Api'); if (typeof AscBuilder !== 'undefined') for (var b in AscBuilder) if (AscBuilder[b] && AscBuilder[b].prototype) add(AscBuilder[b].prototype); [['Api.GetPresentation()', function () { return Api.GetPresentation(); }], ['einer Folie, z. B. Api.GetPresentation().GetSlideByIndex(0)', function () { return Api.GetPresentation().GetSlideByIndex(0); }], ['Api.GetActiveSheet()', function () { return Api.GetActiveSheet(); }], ['einem Bereich, z. B. Api.GetActiveSheet().GetRange("A1")', function () { return Api.GetActiveSheet().GetRange('A1'); }], ['Api.GetDocument()', function () { return Api.GetDocument(); }], ['einem Absatz', function () { return Api.GetDocument().GetElement(0); }]].forEach(function (f) { try { add(f[1](), f[0]); } catch (e) {} }); return Object.keys(seen).map(function (k) { var w = words(k), hit = want.filter(function (x) { return w.indexOf(x) >= 0; }); if (k === name) return seen[k].from ? [99, k + ' (an ' + seen[k].from + ')'] : [0, k]; return [hit.filter(function (x) { return !/^(get|set|add|all|by)$/.test(x); }).length * 3 + hit.length - w.length * 0.5, k]; }).filter(function (x) { return x[0] >= 2; }).sort(function (a, b) { return b[0] - a[0]; }).slice(0, 6).map(function (x) { return x[1]; }); },
    _type: function (t) { var all = { column: 'bar', bar: 'horizontalBar', line: 'lineNormal', area: 'area', pie: 'pie', doughnut: 'doughnut', scatter: 'scatter' }; if (t && !all[t]) throw new Error('Diagrammtyp „' + t + '“ gibt es nicht. Möglich: ' + Object.keys(all).join(', ') + '.'); return all[t || 'column']; },
    numbers: function (chart, f) { if (!chart || !chart.SetAxieNumFormat || !f) throw new Error('bh.numbers braucht ein Diagramm und ein Format wie "#,##0.00 €".'); ['left', 'right', 'bottom', 'top'].forEach(function (a) { try { chart.SetAxieNumFormat(f, a); } catch (e) {} }); var n = chart.GetAllSeries ? chart.GetAllSeries().length : 1; if (chart.SetSeriaNumFormat) for (var i = 0; i < n; i++) chart.SetSeriaNumFormat(f, i); /* Beschriftungen über den Säulen haben ein eigenes Format, das die API nicht erreicht */ var c = chart.Chart; if (c && c.getAllSeries) { c.getAllSeries().forEach(function (s) { var l = s.dLbls; if (l && l.numFmt && l.numFmt.setFormatCode) { l.numFmt.setFormatCode(f); l.numFmt.setSourceLinked(false); } }); if (c.handleUpdateInternalChart) c.handleUpdateInternalChart(); } return chart; },
    _img: function (path, w, h) { var i = __images[path]; if (!i) throw new Error('Bild „' + path + '“ fehlt. Gib den Pfad auch im Feld images an.'); if (!w && !h) w = 12; return [i.url, Math.round((w || h * i.width / i.height) * 360000), Math.round((h || w * i.height / i.width) * 360000)]; },`;

/** Word und PowerPoint: Text und Form in einem Aufruf gestalten */
const FORMAT = `cells: function (t) { var o = [], w; for (var r = 0; (w = t.GetRow(r)) && w.GetCellsCount && (!t.GetRowsCount || r < t.GetRowsCount()); r++) for (var k = 0; k < w.GetCellsCount(); k++) o.push(w.GetCell(k)); return o; },
    format: function (o, f) {
      var self = this;
      if (typeof o === 'number' && !Api.GetPresentation) { var at = o; o = Api.GetDocument().GetElement(at); if (!o) throw new Error('An Position ' + at + ' steht nichts. bh.outline() zeigt die Positionen.'); }
      var t = o && o.GetClassType ? o.GetClassType() : '';
      if (Array.isArray(o)) { o.forEach(function (x) { self.format(x, f); }); return o; }
      if (!t) throw new Error('bh.format braucht einen Absatz, eine Form, eine Tabelle oder eine Liste davon.');
      if (t === 'table') { this.cells(o).forEach(function (c) { self.format(c.GetContent().GetAllParagraphs(), f); }); return o; }
      if (o.GetDocContent) { if (f.fill) o.SetFill(f.fill === 'keine' ? Api.CreateNoFill() : f.fill); if (f.line) o.SetLine(f.line === 'keine' ? Api.CreateStroke(0, Api.CreateNoFill()) : Api.CreateStroke((f.lineWidth || 1) * 12700, f.line)); var c = o.GetDocContent(); if (c) self.format(c.GetAllParagraphs(), f); return o; }
      if (f.pt) o.SetFontSize(f.pt * 2);
      if (f.color) o.SetColor(f.color);
      if (f.bold !== undefined) o.SetBold(f.bold);
      if (f.italic !== undefined) o.SetItalic(f.italic);
      if (f.font) o.SetFontFamily(f.font);
      if (f.align && o.SetJc) o.SetJc(f.align === 'block' ? 'both' : f.align);
      if (f.gap !== undefined && o.SetSpacingAfter) { o.SetSpacingBefore(0); o.SetSpacingAfter(Math.round(f.gap * 20)); }
      if (f.style && o.SetStyle) o.SetStyle(f.style);
      if (f.bullet === false) o.SetBullet(null);
      else if (f.bullet) { if (Api.GetPresentation && Api.CreateBullet) o.SetBullet(Api.CreateBullet('•')); else { var l = Api.GetDocument().GetAllParagraphs().filter(function (x) { var s = x.GetStyle(); return s && /^list bullet$/i.test(s.GetName()) && x.GetNumbering(); })[0]; try { o.SetStyle('List Bullet'); } catch (e) {} o.SetNumbering(l ? l.GetNumbering() : Api.GetDocument().CreateNumbering('bullet').GetLevel(0)); } }
      return o;
    },`;

/** Kurze Wege für häufige Aufgaben (im Skript: bh.…), damit auch kleinere Modelle ohne Umwege zum Ziel kommen. Maße in cm, Schriftgrößen in pt, Folien ab 1. */
const HELPERS: Record<LiveKind, string> = {
  docx: `{
    ${COMMON}
    ${FORMAT}
    outline: function () { var d = Api.GetDocument(), o = []; for (var i = 0; i < d.GetElementsCount(); i++) { var e = d.GetElement(i), t = e.GetClassType(); o.push(i + ' ' + t + (t === 'paragraph' ? ' [' + (e.GetStyle() ? e.GetStyle().GetName() : '') + '] ' + e.GetText().trim() : t === 'table' ? this.cells(e).map(function (r, k) { return '\\n    Zeile ' + k + ': ' + r.join(' | '); }).join('') : '')); } return o.join('\\n'); },
    _table: function (t) { if (typeof t === 'number') t = Api.GetDocument().GetElement(t); if (!t || !t.GetClassType || t.GetClassType() !== 'table') throw new Error('Das ist keine Tabelle. bh.outline() zeigt die Positionen.'); return t; },
    cells: function (t) { t = this._table(t); var out = []; for (var r = 0; r < t.GetRowsCount(); r++) { var row = t.GetRow(r), line = []; for (var c = 0; c < row.GetCellsCount(); c++) line.push(row.GetCell(c).GetContent().GetText().trim()); out.push(line); } return out; },
    _rows: function (t) { return ' Vorhanden: ' + this.cells(t).map(function (r, k) { return '\\n    Zeile ' + k + ': ' + r.join(' | '); }).join(''); },
    _match: function (list, text) { var q = String(text).trim().toLowerCase(), tests = [function (v) { return v === q; }, function (v) { return v.indexOf(q) === 0; }, function (v) { return v.indexOf(q) >= 0; }]; for (var i = 0; q && i < tests.length; i++) { var hit = []; list.forEach(function (row, k) { if (row.some(function (v) { return tests[i](v.trim().toLowerCase()); })) hit.push(k); }); if (hit.length) return hit; } return []; },
    _row: function (t, r) { var rows = this.cells(t), n = rows.length; if (typeof r === 'string' && !/^-?\\d+$/.test(r)) { var hit = this._match(rows, r); if (hit.length === 1) return hit[0]; throw new Error((hit.length ? '„' + r + '“ steht in mehreren Zeilen (' + hit.join(', ') + '). Nimm die Nummer.' : 'Eine Zeile mit „' + r + '“ gibt es nicht.') + this._rows(t)); } var k = +r < 0 ? n + +r : +r; if (!(k >= 0 && k < n)) throw new Error('Zeile ' + r + ' gibt es nicht (Zählung ab 0).' + this._rows(t)); return k; },
    _col: function (t, r, c) { var rows = this.cells(t), n = rows[r].length, w = rows[0].length, k = +c; if (typeof c === 'string' && !/^-?\\d+$/.test(c)) { var hit = this._match(rows[0].map(function (v) { return [v]; }), c); if (hit.length !== 1) { var other = this._match(rows, c); throw new Error('Die Spalte „' + c + '“ ' + (hit.length ? 'ist nicht eindeutig.' : 'gibt es nicht.') + (!hit.length && other.length === 1 ? ' „' + c + '“ steht in Zeile ' + other[0] + ': bh.cell(tabelle, "' + c + '", text) füllt deren letzte Zelle.' : '') + this._rows(t)); } k = hit[0]; if (n < w) k = Math.max(0, n - w + k); } /* verbundene Zellen (Summenzeilen): vom Ende her zählen */ else if (k < 0) k = n + k; else if (k >= n && k < w) k = n - w + k; if (!(k >= 0 && k < n)) throw new Error('Zelle ' + r + ', ' + c + ' gibt es nicht (Zählung ab 0).' + this._rows(t)); return k; },
    cell: function (t, r, c, text) { t = this._table(t); if (text === undefined) { if (typeof r !== 'string' || c === undefined) throw new Error('Die Spalte fehlt: bh.cell(tabelle, zeile, spalte, text). Kürzer für die letzte Zelle einer Zeile: bh.cell(tabelle, "Text der Zeile", text).' + this._rows(t)); text = c; c = -1; r = this._row(t, r); var full = this.cells(t)[r]; if (full.filter(function (v) { return v; }).length > 2) throw new Error('Zeile ' + r + ' hat mehrere Werte, nenne die Spalte: bh.cell(tabelle, zeile, "' + (this.cells(t)[0][2] || 'Spalte') + '", text).' + this._rows(t)); } r = this._row(t, r); c = this._col(t, r, c); var z = t.GetRow(r).GetCell(c), p = z.GetContent().GetElement(0), run = p.GetElement(0), pr = run && run.GetTextPr ? run.GetTextPr() : null; p.RemoveAllElements(); var n = p.AddText(String(text)); if (pr && n && n.SetTextPr) n.SetTextPr(pr); return z; },
    row: function (t, values, at) { t = this._table(t); if (!Array.isArray(values)) throw new Error('bh.row braucht die Werte als Liste: bh.row(tabelle, ["a", "b"], vorZeile).'); var n = t.GetRowsCount(); at = at === undefined || +at >= n ? n : this._row(t, at); if (at < 1) at = 1; var size = function (k) { return k >= 1 && k < n ? t.GetRow(k).GetCellsCount() : 0; }; /* Muster: Nachbarzeile mit genug Zellen, nicht der Kopf und keine verbundene Summenzeile */ var by = size(at - 1) >= values.length ? at - 1 : size(at) >= values.length ? at : n === 1 && t.GetRow(0).GetCellsCount() >= values.length ? 0 : -1; if (by < 0) throw new Error('Hier passt keine Zeile mit ' + values.length + ' Werten hin.' + this._rows(t)); t.GetRow(by).AddRows(1, by === at); var self = this; values.forEach(function (v, c) { self.cell(t, at, c, v); }); return t.GetRow(at); },
    headings: function (level) { return Api.GetDocument().GetAllParagraphs().filter(function (p) { var s = p.GetStyle(), m = /^(?:(title|titel)|(?:heading|überschrift) ?(\\d))$/i.exec(s ? s.GetName() : ''); return !!m && (level === undefined || (m[1] ? 0 : +m[2]) === level); }); },
    font: function (name) { var d = Api.GetDocument(); d.GetDefaultTextPr().SetFontFamily(name); d.GetAllStyles().forEach(function (s) { if (s.GetTextPr) s.GetTextPr().SetFontFamily(name); }); d.GetAllParagraphs().forEach(function (p) { p.SetFontFamily(name); }); },
    paragraph: function (text, style, at) { var d = Api.GetDocument(), p = Api.CreateParagraph(); p.AddText(text); if (style) { var s = d.GetStyle(style); if (!s || s.GetName().toLowerCase() !== style.toLowerCase()) throw new Error('Formatvorlage „' + style + '“ gibt es nicht. Vorhanden: ' + d.GetAllStyles().filter(function (x) { return !x.GetType || x.GetType() === 'paragraph'; }).map(function (x) { return x.GetName(); }).slice(0, 40).join(', ')); p.SetStyle(s); } if (at === undefined) d.Push(p); else d.AddElement(at, p); return p; },
    table: function (rows, at) { var d = Api.GetDocument(), t = Api.CreateTable(rows[0].length, rows.length); t.SetWidth('percent', 100); var s = d.GetStyle('Table Grid'); if (s) t.SetStyle(s); rows.forEach(function (r, i) { r.forEach(function (v, j) { var p = t.GetCell(i, j).GetContent().GetElement(0); p.AddText(String(v)); if (!i) p.SetBold(true); }); }); if (at === undefined) d.Push(t); else d.AddElement(at, t); return t; },
    image: function (path, w, at) { var d = Api.GetDocument(), i = this._img(path, w || 16), p = Api.CreateParagraph(); p.AddDrawing(Api.CreateImage(i[0], i[1], i[2])); if (at === undefined) d.Push(p); else d.AddElement(at, p); return p; }
  }`,
  xlsx: `{
    ${COMMON}
    _range: function (a) { var m = a.lastIndexOf('!'), all = Api.GetSheets(), names = all.map(function (s) { return s.GetName(); }); if (m < 0 && all.length > 1 && Api.__bhSheet) return Api.__bhSheet.GetRange(a); if (m < 0) { if (all.length > 1) throw new Error('Die Mappe hat mehrere Blätter. Schreib das Blatt dazu, z. B. "' + names[0] + '!' + a + '". Vorhanden: ' + names.join(', ')); return Api.GetActiveSheet().GetRange(a); } var n = a.slice(0, m).replace(/^'|'$/g, '').replace(/''/g, "'"), i = names.indexOf(n); if (i < 0) throw new Error('Das Blatt „' + n + '“ gibt es nicht. Vorhanden: ' + names.join(', ')); return all[i].GetRange(a.slice(m + 1)); },
    format: function (r, f) { if (typeof r === 'string') r = this._range(r); if (f.fill) r.SetFillColor(f.fill); if (f.color) r.SetFontColor(f.color); if (f.bold !== undefined) r.SetBold(f.bold); if (f.pt) r.SetFontSize(f.pt); if (f.font) r.SetFontName(f.font); if (f.align) r.SetAlignHorizontal(f.align); if (f.number) r.SetNumberFormat(f.number); return r; },
    where: function (a, test, f) { var self = this, r = this._range(a), v = r.GetValue2 ? r.GetValue2() : r.GetValue(), n = 0, m = /^(.*!)?\\$?([A-Z]+)\\$?(\\d+):\\$?([A-Z]+)/.exec(a); if (!m || !Array.isArray(v)) throw new Error('bh.where braucht einen Bereich mit mehreren Zeilen wie "A2:F9".'); v.forEach(function (row, i) { if (!test(row.map(function (x) { return x !== '' && x !== null && !isNaN(x) ? +x : x; }), i)) return; n++; self.format((m[1] || '') + m[2] + (+m[3] + i) + ':' + m[4] + (+m[3] + i), f); }); return n + ' Zeilen'; },
    outline: function () { return Api.GetSheets().map(function (s) { var u = s.GetUsedRange(), c = (s.GetAllCharts ? s.GetAllCharts() : []).map(function (c, i) { var x = c.Chart, t = '', r = []; try { t = x.chart.title.tx.rich.content.GetText().trim(); } catch (e) {} try { r = x.getAllSeries().map(function (y) { return y.val.numRef.f; }); } catch (e) {} return '\\n  Diagramm ' + i + (t ? ' „' + t + '“' : '') + (r.length ? ': ' + r.join(', ') : ''); }); return 'Blatt „' + s.GetName() + '“, ' + u.GetAddress(false, false) + c.join(''); }).join('\\n'); },
    image: function (path, col, row, w, h) { var i = this._img(path, w, h); Api.GetActiveSheet().AddImage(i[0], i[1], i[2], col || 0, 0, row || 0, 0); },
    font: function (name) { Api.GetSheets().forEach(function (s) { s.GetUsedRange().SetFontName(name); }); },
    chart: function (range, type, title, col, row, w, h) { var s = this._range(range).GetWorksheet(), m = range.lastIndexOf('!'); range = "'" + s.GetName().replace(/'/g, "''") + "'!" + range.slice(m + 1).replace(/\\$/g, '').replace(/([A-Z]+)([0-9]+)/g, '$$$1$$$2'); var c = s.AddChart(range, false, this._type(type), 2, (w || 14) * 360000, (h || 8) * 360000, col === undefined ? 5 : col, 0, row === undefined ? 1 : row, 0); if (!c) throw new Error('Diagramm nicht möglich, Bereich prüfen'); if (title) c.SetTitle(title, 13); return c; }
  }`,
  pptx: `{
    ${COMMON}
    ${FORMAT}
    slide: function (n) { if (n && n.GetClassType) return n; var p = Api.GetPresentation(), s = typeof n === 'number' && n > 0 ? p.GetSlideByIndex(n - 1) : null; if (!s) throw new Error('Folie ' + n + ' gibt es nicht (vorhanden: 1 bis ' + p.GetSlidesCount() + ').'); return s; },
    shape: function (slide, k) { var l = this.slide(slide).GetAllDrawings(), s = typeof k === 'number' ? l[k] : l.filter(function (d) { var c = d.GetDocContent && d.GetDocContent(); return d.GetName() === k || (c && c.GetText().indexOf(k) >= 0); })[0]; if (!s) throw new Error('Form „' + k + '“ gibt es auf dieser Folie nicht. bh.outline() zeigt alle.'); return s; },
    outline: function () { var p = Api.GetPresentation(), o = [], cm = function (v) { return Math.round(v / 36000) / 10; }; for (var i = 0; i < p.GetSlidesCount(); i++) p.GetSlideByIndex(i).GetAllDrawings().forEach(function (s, k) { var c = s.GetDocContent && s.GetDocContent(); o.push({ slide: i + 1, shape: k, type: s.GetClassType(), x: cm(s.GetPosX()), y: cm(s.GetPosY()), w: cm(s.GetWidth()), h: cm(s.GetHeight()), text: c ? c.GetText().trim() : undefined }); }); return { width: cm(p.GetWidth()), height: cm(p.GetHeight()), shapes: o }; },
    background: function (n, color) { var p = Api.GetPresentation(); if (n === 'alle') for (var i = 0; i < p.GetSlidesCount(); i++) p.GetSlideByIndex(i).SetBackground(color); else this.slide(n).SetBackground(color); },
    notes: function (n, text) { var s = this.slide(n), g = s.GetNotesPage && s.GetNotesPage(), b = g && g.GetBodyShape && g.GetBodyShape(); if (b) this.text(b, String(text).split('\\n')); else s.AddNotesText(String(text)); },
    font: function (name) { var self = this, p = Api.GetPresentation(); for (var i = 0; i < p.GetSlidesCount(); i++) { p.GetSlideByIndex(i).GetAllShapes().forEach(function (s) { var c = s.GetDocContent(); if (c) c.GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); p.GetSlideByIndex(i).GetAllTables().forEach(function (t) { self.cells(t).forEach(function (c) { c.GetContent().GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); }); } },
    text: function (shape, lines) { var c = shape.GetDocContent(), f = c.GetElement(0); lines = [].concat(lines); while (c.GetElementsCount() > lines.length) c.RemoveElement(c.GetElementsCount() - 1); lines.forEach(function (t, i) { var q = i < c.GetElementsCount() ? c.GetElement(i) : null; if (!q) { q = f.Copy(); c.Push(q); } var r = null; for (var k = q.GetElementsCount() - 1; k >= 0; k--) { var e = q.GetElement(k); if (e.GetClassType() === 'run') { if (r) r.Delete(); r = e; } } if (r) { r.ClearContent(); r.AddText(t); } else q.AddText(t); }); },
    addSlide: function (like, title, bullets) { var p = Api.GetPresentation(), n = this.slide(like || 1).Duplicate(), self = this; n.MoveTo(p.GetSlidesCount() - 1); n = p.GetSlideByIndex(p.GetSlidesCount() - 1); var sh = n.GetAllShapes().filter(function (s) { return s.GetDocContent(); }).sort(function (a, b) { return a.GetPosY() - b.GetPosY(); }); n.GetAllDrawings().forEach(function (d) { if (d.GetClassType() !== 'shape') d.Delete(); }); if (sh[0]) self.text(sh[0], title); sh.slice(1).forEach(function (s, i) { if (i === 0 && bullets && bullets.length) self.text(s, bullets); else s.Delete(); }); if (n.GetNotesPage) self.notes(n, ''); return n; },
    ink: function (fill) { var v = parseInt(String(fill).replace('#', ''), 16); return ((v >> 16 & 255) * 0.3 + (v >> 8 & 255) * 0.59 + (v & 255) * 0.11) > 150 ? '#1B1F27' : '#FFFFFF'; },
    _below: function (slide, tall) { var end = 0; slide.GetAllDrawings().forEach(function (d) { var b = (d.GetPosY() + d.GetHeight()) / 360000, c = d.GetDocContent && d.GetDocContent(); if (b < tall * 0.97 && d.GetPosY() / 360000 < tall * 0.88 && (!c || c.GetText().trim() || !d.GetPlaceholder || !d.GetPlaceholder())) end = Math.max(end, b); }); return end; },
    _clear: function (slide, f, tall) { var end = 0, rows = [].concat(f.text).join('\\n').split('\\n'), tw = Math.min(f.w, Math.max.apply(null, rows.map(function (l) { return l.length; })) * (f.pt || 18) * 0.0353 * 0.55 + 0.5), tx = f.align === 'right' ? f.x + f.w - tw : f.align === 'center' ? f.x + (f.w - tw) / 2 : f.x; slide.GetAllDrawings().forEach(function (d) { if (!d.GetFill || (d.GetPlaceholder && d.GetPlaceholder())) return; try { if (/nofill/i.test(JSON.stringify(d.GetFill().ToJSON ? d.GetFill().ToJSON() : ''))) return; } catch (e) {} var x = d.GetPosX() / 360000, y = d.GetPosY() / 360000, b = y + d.GetHeight() / 360000, r = x + d.GetWidth() / 360000; var cross = tx < r - 0.1 && tx + tw > x + 0.1 && f.y < b - 0.05 && f.y + f.h > y + 0.05, inside = tx >= x - 0.1 && tx + tw <= r + 0.1 && f.y >= y - 0.05 && f.y + f.h <= b + 0.05; if (cross && !inside && f.y > y && b - y < tall * 0.9) end = Math.max(end, b); }); if (!end) return f.y; /* Der Kasten braucht nur so viel Höhe wie sein Text */ var need = [].concat(f.text).join('\\n').split('\\n').length * (f.pt || 18) * 0.0353 * 1.25 + 0.25; f.h = Math.min(f.h, Math.max(need, 0.6)); if (end + 0.1 + f.h > tall - 0.1) throw new Error('Der Text läge halb auf einer Fläche, die bis y = ' + end.toFixed(1) + ' cm reicht; darunter sind nur ' + (tall - end).toFixed(1) + ' cm frei. Schreib ihn in eine Zeile, nimm weniger pt oder einen anderen Platz.'); return Math.min(end + 0.2, tall - 0.1 - f.h); },
    /* Reicht das Textfeld der Folie bis unter den neuen Kasten, rückt es zusammen; die Schrift wird nur kleiner, wenn es sonst nicht passt */
    _room: function (slide, f) { slide.GetAllDrawings().forEach(function (d) { var c = d.GetDocContent && d.GetDocContent(); if (!c || !d.GetPlaceholder || !d.GetPlaceholder() || !c.GetText().trim()) return; var x = d.GetPosX() / 360000, y = d.GetPosY() / 360000, w = d.GetWidth() / 360000, h = d.GetHeight() / 360000, next = f.y - 0.3 - y; if (h < 4 || f.x >= x + w || f.x + f.w <= x || f.y >= y + h || next < h * 0.55) return; var ps = c.GetAllParagraphs(), size = 0; ps.forEach(function (q) { for (var i = 0; i < q.GetElementsCount(); i++) { var r = q.GetElement(i), tp = r.GetTextPr && r.GetTextPr(), z = tp && tp.GetFontSize && tp.GetFontSize(); if (z) size = Math.max(size, z / 2); } }); if (!size) return; var need = function (pt) { return ps.reduce(function (sum, q) { return sum + (Math.ceil(q.GetText().trim().length * pt * 0.0353 * 0.6 / (w - 1.8)) || 1) * pt * 0.0353 * 1.2 + pt * 0.0353 * 0.35; }, 0.3); }, pt = size; while (pt > 14 && need(pt) > next) pt -= 1; if (need(pt) > next) return; d.SetSize(w * 360000, next * 360000); if (pt < size) ps.forEach(function (q) { q.SetFontSize(Math.round(pt * 2)); }); }); },
    box: function (n, f) { if (f.text) f.text = [].concat(f.text).join('\\n').split('\\n'); var slide = this.slide(n), page = Api.GetPresentation(), wide = page.GetWidth() / 360000, tall = page.GetHeight() / 360000; if (f.x === undefined) { f.x = wide * 0.06; if (f.y === undefined) slide.GetAllDrawings().forEach(function (d) { var c = d.GetDocContent && d.GetDocContent(); if (c && d.GetPlaceholder && d.GetPlaceholder() && c.GetText().trim() && d.GetHeight() / 360000 > 4) f.x = Math.min(d.GetPosX() / 360000, wide * 0.3); }); if (!f.w) f.w = wide * 0.94 - f.x; } if (!f.w) f.w = wide - f.x - wide * 0.06; if (!f.h) f.h = Math.max(1, [].concat(f.text || '').length * (f.pt || 18) * 0.05); if (f.x + f.w > wide - 0.5) { f.w = Math.min(f.w, wide * 0.88); f.x = Math.max(0.5, Math.min(f.x, wide - 0.5 - f.w)); } if (f.y === undefined) { f.y = this._below(slide, tall) + 0.3; if (f.y + f.h > tall * 0.92 && f.text) { var low = f.y; f.y = tall * 0.92 - f.h; this._room(slide, f); f.y = Math.max(f.y, Math.min(low, this._below(slide, tall) + 0.2)); } if (f.y + f.h > tall - 0.3) throw new Error('Unter dem Inhalt ist kein Platz für ' + f.h.toFixed(1) + ' cm (frei ab y = ' + f.y.toFixed(1) + ', Folie ' + tall.toFixed(1) + ' cm hoch). Nimm weniger pt oder h, oder bau die Folie mit SlidesEdit neu auf.'); } else { if (!f.fill && f.text) f.y = this._clear(slide, f, tall); if (f.text) this._room(slide, f); } var none = Api.CreateNoFill(), s = Api.CreateShape(f.form || (f.round ? 'roundRect' : 'rect'), f.w * 360000, f.h * 360000, f.fill ? Api.CreateSolidFill(f.fill) : none, f.line ? Api.CreateStroke((f.lineWidth || 1) * 12700, f.line) : Api.CreateStroke(0, none)); s.SetPosition(f.x * 360000, f.y * 360000); if (f.text) { var color = f.color || (f.fill && this.ink(f.fill)), c = s.GetDocContent(); [].concat(f.text).forEach(function (t, i) { var q = i ? Api.CreateParagraph() : c.GetElement(0), r = Api.CreateRun(); r.AddText(String(t)); if (!color) r.SetFill(Api.CreateSolidFill(Api.CreateSchemeColor('tx1'))); q.AddElement(r); if (i) c.Push(q); }); this.format(c.GetAllParagraphs(), { pt: f.pt || 18, color: color, bold: !!f.bold, font: f.font, align: f.align || (f.fill ? 'center' : 'left') }); s.SetVerticalTextAlign(f.fill ? 'center' : 'top'); } slide.AddObject(s); return s; },
    table: function (n, rows, x, y, w, h) { var slide = this.slide(n), self = this, t = Api.CreateTable(rows[0].length, rows.length); t.SetPosition(x * 360000, y * 360000); t.SetSize(w * 360000, (h || rows.length * 1.1) * 360000); rows.forEach(function (r, i) { var row = t.GetRow(i); row.SetHeight((h ? h / rows.length : 1.1) * 360000); r.forEach(function (v, k) { var p = row.GetCell(k).GetContent().GetElement(0); p.AddText(String(v)); if (!i) p.SetBold(true); p.SetFontSize(28); }); }); slide.AddObject(t); return t; },
    textbox: function (slide, text, x, y, w, h, pt, color) { return this.box(slide, { text: text, x: x, y: y, w: w, h: h, pt: pt, color: color }); },
    image: function (n, path, x, y, w, h) { var i = this._img(path, w, h), d = Api.CreateImage(i[0], i[1], i[2]); d.SetPosition((x || 0) * 360000, (y || 0) * 360000); this.slide(n).AddObject(d); return d; },
    chart: function (slide, type, categories, series, x, y, w, h, title) { var names = Object.keys(series), c = Api.CreateChart(this._type(type), names.map(function (k) { return series[k]; }), names, categories, w * 360000, h * 360000, 24); c.SetPosition(x * 360000, y * 360000); if (title) c.SetTitle(title, 14); var none = Api.CreateNoFill(); if (c.SetFill) c.SetFill(none); if (c.SetOutLine) c.SetOutLine(Api.CreateStroke(0, none)); if (c.SetMajorHorizontalGridlines) c.SetMajorHorizontalGridlines(Api.CreateStroke(6350, '#8A93A3')); this.slide(slide).AddObject(c); return c; }
  }`,
};

export interface ScriptImage {
  url: string;
  width: number;
  height: number;
}

/**
 * Verpackt ein Skript: Rückgabe als JSON {ok} oder {error}. Bei einem Syntaxfehler kommt vom Editor gar nichts zurück.
 * In Excel gelten währenddessen Punkt und Komma wie im Englischen; sonst würde 150.5 stillschweigend zu Text.
 */
export function wrapScript(code: string, kind: LiveKind, { helpers = false, readOnly = false, images = {} as Record<string, ScriptImage> } = {}): string {
  // Englische Schreibweise für Zahlen und Formeln. Excel hält schon das Umstellen für eine Änderung, deshalb beim reinen Mitlesen ohne.
  const cell = kind === 'xlsx' && !readOnly;
  // Der Editor lehnt jedes Skript mit „import “ ab, auch wenn das Wort nur in einem Text steht
  code = code.replace(/\bimport(?=[\s(])/g, 'impor\\u0074');
  return `(function(${HIDDEN.join(',')}){${cell ? 'var __l=Api.GetLocale();Api.SetLocale(1033);' : ''}try{${helpers ? `${COLORS}var __images=${JSON.stringify(images)},bh=${HELPERS[kind]};${kind === 'pptx' ? 'Api.GetDocument=function(){return Api.GetPresentation()};' : ''}` : ''}var __r=(function(){\n${code}\n})();if(__r&&__r.GetClassType)__r=null;return JSON.stringify({ok:__r===undefined?null:__r})}catch(e){var __e=String(e&&e.message||e),__n=[];${helpers ? "try{var __m=/(\\w+) is not a function/.exec(__e);if(__m)__n=bh._near(__m[1])}catch(x){}" : ''}return JSON.stringify({error:__e,near:__n.length?__n:undefined})}${cell ? 'finally{Api.SetLocale(__l)}' : ''}})()`;
}

/** Ergebnis aus wrapScript lesen */
export function readScriptResult(raw: unknown): { value?: unknown; error?: string; near?: string[] } {
  if (typeof raw !== 'string') return { error: 'Das Skript lief nicht. Meist ist es ein Syntaxfehler (Klammern, Anführungszeichen); sonst ist im Editor gerade ein Dialog offen.' };
  try {
    const r = JSON.parse(raw) as { ok?: unknown; error?: string; near?: string[] };
    return r.error !== undefined ? { error: r.error, ...(r.near ? { near: r.near } : {}) } : { value: r.ok };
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
    if (S.track && n === 1 && r.hunks) {
      /* Nur die geänderten Wörter markieren, von hinten nach vorn; gesucht wird die k-te gleiche Stelle im Absatz */
      var p = d.Search(r.find, true)[0].GetParagraph(0), text = p.GetText({ Numbering: false }), start = text.indexOf(r.find);
      if (start < 0) throw new Error('Fundstelle nicht im Absatz');
      r.hunks.forEach(function (h) {
        var from = start + h.from, old = text.slice(from, start + h.to), k = 0, at;
        if (!old) { old = /\\S*\\s*$/.exec(text.slice(0, from))[0]; from -= old.length; }
        if (!old) throw new Error('Kein Text vor der Einfügung');
        for (at = text.indexOf(old); at >= 0 && at < from; at = text.indexOf(old, at + old.length)) k++;
        if (at !== from) throw new Error('Stelle nicht eindeutig');
        if (h.text) p.Search(old, true)[k].AddText(h.text, 'after');
        if (h.to > h.from) p.Search(old, true)[k].Delete();
      });
      return;
    }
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
  slide.GetAllTables().forEach(function (t) { /* Tabellen auf Folien kennen GetRowsCount nicht */ for (var i = 0, row; (row = t.GetRow(i)) && row.GetCellsCount; i++) { for (var j = 0; j < row.GetCellsCount(); j++) add(row.GetCell(j).GetContent()); } });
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
  if (texts.some((t) => /[\n\r\t^]/.test(t)) || (kind === 'docx' && spec.replacements?.some((r) => /^#{1,6}\s|\*\*[^*]+\*\*/.test(r.replace))) || (kind === 'docx' && texts.some((t) => t.length > 250))) return null;
  const data = { replacements: kind === 'docx' && spec.trackChanges ? spec.replacements?.map((r) => { const h = wordHunks(r.find, r.replace); return h.length === 1 && h[0]!.to - h[0]!.from === r.find.length ? r : { ...r, hunks: h.reverse() }; }) : spec.replacements, comments: spec.comments, track: spec.trackChanges, cells: spec.cells?.map((c) => ({ ...c, value: c.formula ? `=${c.formula.replace(/^=/, '')}` : c.value })), author: spec.author || 'Browser Harness' };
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
  images?: string[];
  description?: string;
}

export const OfficeScriptTool: Tool<OfficeScriptInput> = {
  name: 'OfficeScript',
  label: 'Im Dokument arbeiten',
  kind: 'write',
  description: `Arbeitet live im Office-Editor neben dem Chat an einer .docx-, .xlsx- oder .pptx-Datei: JavaScript mit der Document-Builder-API (globales Objekt Api). Der Nutzer sieht die Änderung sofort und kann sie mit Strg+Z zurücknehmen; gespeichert wird von selbst. Nutze es für gezielte Änderungen, die OfficeEdit nicht kann: Formatierung, neue Absätze, Tabellen, Diagramme, einzelne Formen. Text oder Zellwerte ersetzen, Zeilen und Spalten in Tabellen einfügen oder streichen (Word und Excel): OfficeEdit, dort gehen Summen, Formeln und Diagramme mit. Ganze Folien neu gestalten, einfügen, umsortieren: SlidesEdit. Lies die Datei vorher mit Read; nimm für bestehende Office-Dateien nicht Python.
Der Code ist ein Funktionsrumpf, synchron, ohne import und ohne Netz. return gibt Werte zurück, z. B. um erst etwas nachzusehen. Farben immer als "#RRGGBB".
Nimm zuerst die Helfer bh.… (Maße in cm, Schrift in pt). Direkt in der API gelten EMU (1 cm = 360000; SetPosition und SetSize auf Folien nehmen auch cm), in Word und PowerPoint halbe Punkt (SetFontSize(24) = 12 pt) und Nummern ab 0. return bh.methods(objekt) nennt alle Methoden eines Objekts; rate keine Namen.
bh.format(ziel, {pt, color, bold, italic, font, align, gap, style, bullet}) gestaltet Text (gap: Abstand nach dem Absatz in pt; style: Name einer Word-Formatvorlage; bullet: true macht einen Aufzählungspunkt daraus, false wieder einen gewöhnlichen Absatz); ziel in Word: Position aus bh.outline(), Absatz, Fundstelle, Tabelle oder eine Liste davon, in PowerPoint: Form oder Tabelle (dort auch fill, line), in Excel: Bereich "A1:C1", bei mehreren Blättern "Blatt!A1:C1" (auch fill, number). bh.numbers(diagramm, "#,##0.00 €") setzt das Zahlenformat eines Diagramms; Formate immer englisch schreiben, angezeigt wird 1.240,50 €. Eigene Bilder (z. B. von DrawImage) gehören mit Pfad ins Feld images und kommen mit bh.image hinein.
Word:
  return bh.outline() // Übersicht mit Positionen und Formatvorlagen
  bh.paragraph("§ 4 Schluss", "Heading 2"); bh.paragraph("Text"); bh.table([["Artikel","Preis"],["Schraube","0,45 €"]]); bh.image("bilder/plan.png", 16); // ans Ende, mit Position als letztem Wert dort; bh.font("Montserrat") für das ganze Dokument
  var d = Api.GetDocument(); bh.format(d.GetElement(3), {pt: 14, color: "#1F4E79", bold: true}); d.RemoveElement(5);
  bh.row(8, ["4","Bondrucker","2","189,00 €","378,00 €"], "Zwischensumme"); // Tabelle an Position 8: fügt eine NEUE Zeile vor der Zeile mit „Zwischensumme“ ein
  bh.cell(8, "Gesamtbetrag", "7.732,00 €"); // Summenzeile: füllt die letzte Zelle; in Zeilen mit mehreren Werten die Spalte nach dem Kopf nennen: bh.cell(8, "Bondrucker", "Menge", "3")
  // Statt Text gehen auch Nummern ab 0 (Kopf = 0): bh.cell(8, 5, 4, "…"). Nach bh.row verschieben sie sich, Text nicht. bh.cells(8) liest alle; d.GetElement(8).GetRow(6).Remove() löscht eine Zeile
  bh.format([4, 5, 9], {gap: 3}); // Dokument soll auf weniger Seiten passen: zuerst Text kürzen und Abstände verringern, Schrift nicht unter 9 pt
  bh.format(bh.headings(), {color: "#1E5631"}); // alle Überschriften samt Titel; bh.headings(1) nur Ebene 1, 0 = Titel
  d.Search("Text", true)[0].SetBold(true); // auch SetColor("#C00000"), SetHighlight("yellow"), AddComment(text, autor), Delete
  d.SetTrackRevisions(true) schaltet die Änderungsverfolgung ein (am Ende wieder aus).
Excel:
  return bh.outline() // Blätter, benutzte Bereiche und Diagramme
  bh.where("A2:F9", function (zeile) { return zeile[5] < 100000; }, {color: "#C00000"}); // gestaltet nur die Zeilen, für die die Bedingung stimmt (Werte der Zeile ab 0)
  bh.format("A1:C1", {fill: "#1F4E79", color: "#FFFFFF", bold: true}); bh.format("B2:B9", {number: "#,##0.00 €"});
  Api.GetSheet("Regionen").GetAllCharts()[0].Delete(); // Diagramm entfernen. Neue Blätter und Diagramme legt OfficeEdit fertig gestaltet an (add_sheets, add_charts)
  bh.chart("A1:B5", "column", "Umsatz", 4, 1); /* Bereich, Typ column|bar (waagerecht)|line|pie|doughnut|area|scatter, Titel, Spalte und Zeile der Ecke ab 0 */ bh.image("bilder/logo.png", 6, 0, 4); /* Spalte, Zeile, Breite */ bh.font("Montserrat");
  var s = Api.GetActiveSheet(); /* oder Api.GetSheet("Name"), Api.AddSheet("Neu") */ s.GetRange("B2").SetValue(12.5); s.GetRange("B9").SetValue("=SUM(B2:B8)"); s.GetRange("A1:C2").SetValue([["a","b",1],["c","d",2]]);
  s.SetColumnWidth(0, 20) /* die Breiten passen nach dem Erstellen schon */; s.GetUsedRange().GetValue()
PowerPoint (bei bh.… zählen Folien ab 1, Formen ab 0; du bekommst danach ein Bild der geänderten Folien):
  return bh.outline() // alle Formen mit Text, Lage und Größe
  bh.format(bh.shape(2, 0), {pt: 32, color: "#FFFFFF", fill: "#123456"}); // Form 0 auf Folie 2; statt der Nummer geht auch ein Stück Text der Form
  bh.background(2, "#0B1220"); /* oder "alle" */ bh.text(bh.shape(2, 1), ["Zeile 1", "Zeile 2"]); /* Text ersetzen, Gestaltung bleibt */ bh.notes(2, "Notiz");
  bh.box(2, {x: 2, y: 5, w: 8, h: 3, fill: "#E30613", color: "#FFFFFF", text: "Kasten", pt: 18, round: true}); // ohne fill: freier Text; ohne x und y sucht sich der Kasten Platz unter dem Inhalt
  bh.image(2, "bilder/schloss.png", 20, 4, 10); /* x, y, Breite */ bh.chart(2, "column", ["Q1","Q2"], {"Umsatz": [120, 140]}, 2, 4.5, 21, 12); /* x, y, Breite, Höhe */ bh.table(2, [["Artikel","Preis"],["Schraube","0,45 €"]], 2, 5, 20); bh.font("Montserrat");
  var f = bh.slide(1); f.Duplicate(); f.Delete(); var s = bh.shape(1, 0); s.SetPosition(x, y); s.SetSize(b, h); s.Delete(); // auch hier cm`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Die .docx-, .xlsx- oder .pptx-Datei; sie wird bei Bedarf geöffnet' },
      code: { type: 'string', description: 'JavaScript mit der Document-Builder-API' },
      images: { type: 'array', items: { type: 'string' }, description: 'Pfade der Bilder, die das Skript mit bh.image einfügt' },
      description: { type: 'string', description: 'Was sich ändert, in wenigen Worten auf Deutsch' },
    },
    required: ['path', 'code'],
  },
  isEnabled: ({ services, isSubagent }) => !!services.liveOffice && !isSubagent,
  paths: (i) => [i.path, ...(i.images ?? [])],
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
    const kind = liveKind(p)!;
    const docs = ctx.services.documents!;
    const text = async (b: Uint8Array) => (await docs.extract(b, p, { maxChars: 400_000 })).text;
    const original = await ctx.fs.readFile(p);
    let images: Record<string, ScriptImage>;
    try {
      images = await scriptImages(ctx, i.images);
    } catch (e) {
      return errorResult((e as Error).message);
    }
    const r = await ctx.services.liveOffice!.run(p, wrapScript(i.code, kind, { helpers: true, images }), { open: true });
    if (!r) return errorResult(`Der Office-Editor konnte ${p} nicht öffnen. Nutze ${kind === 'pptx' ? 'SlidesEdit' : 'OfficeEdit'} oder Python.`);
    const { value, error, near } = readScriptResult(r.result);
    const before = await text(original);
    const after = r.bytes ? await text(r.bytes) : before;
    const changed = diffLines(before, after)
      .filter((c) => c.added || c.removed)
      .map((c) => c.value.replace(/\n$/, '').replace(/^/gm, c.added ? '+ ' : '- '))
      .join('\n');
    const out: string[] = [];
    if (error) out.push(`Fehler im Skript: ${error}${hint(error, near, extname(p) === 'docx' && /GetCell|GetRow|RemoveRow|AddRow/.test(i.code))}`, ...(r.bytes ? ['Was davor lief, steht schon im Dokument; führe nur den Rest noch aus.'] : []));
    if (value !== null && value !== undefined) out.push(`Rückgabe: ${(typeof value === 'string' ? value : JSON.stringify(value)).slice(0, 20_000)}`);
    if (r.unsaved) out.push('Die Änderung ist im offenen Dokument, aber noch nicht in der Datei: Der Editor hat keine neue Fassung geliefert. Sag dem Nutzer nicht, dass sie gespeichert ist; lies die Datei gleich noch einmal.');
    else if (!r.bytes && !error) out.push('Am Dokument hat sich nichts geändert.');
    let look: string[] | undefined;
    if (r.bytes) {
      out.push(changed ? `${p} geändert und gespeichert. Textänderungen:\n${changed.slice(0, 6000)}` : `${p} geändert und gespeichert (nur Gestaltung oder Objekte, kein Text).`);
      if (kind === 'pptx') {
        const slides = ((await docs.changedSlides?.(original, r.bytes).catch(() => [])) ?? []).slice(0, 18);
        if (slides.length) {
          ctx.services.liveOffice!.showSlide?.(p, slides[0]!);
          const problems = await deckProblems(ctx, r.bytes, slides);
          const seen = await lookAt(ctx, p, r.bytes, { pages: slides });
          out.push(`Geändert: Folie ${rangeText(slides)}.`, ...(problems.length ? ['Nachbessern:', ...problems] : []), seen.text);
          look = seen.images;
        }
      } else if (!changed) out.push('Wie es aussieht, zeigt dir DocumentView.');
    }
    return { content: out.join('\n'), images: look, isError: !!error || undefined, ...(r.bytes || r.unsaved ? {} : { unchanged: true }), ...(changed ? { display: { type: 'diff' as const, path: p, before, after } } : {}) };
  },
};

/** Was kleineren Modellen nach den häufigsten Fehlern weiterhilft */
function hint(error: string, near?: string[], table = false): string {
  if (/is not a function/.test(error) && table) return '. Für Word-Tabellen: bh.cells(tabelle) liest alle Zellen, bh.cell(tabelle, zeile, spalte, text) füllt eine, bh.row(tabelle, werte, vorZeile) fügt eine Zeile ein (Zeile und Spalte als Nummer ab 0 oder als Text), tabelle.GetRow(i).Remove() löscht eine. Statt der Tabelle geht auch ihre Position.';
  if (/is not a function/.test(error)) return `. Diese Methode gibt es an diesem Objekt nicht${near ? `, ähnliche: ${near.join(', ')}` : ''}; return bh.methods(objekt) nennt die vorhandenen.`;
  if (/setting '[xy]'/.test(error)) return '. Ein Argument fehlt oder hat die falsche Form; nimm für Diagramme, Bilder und Kästen bh.chart, bh.image und bh.box.';
  if (/(null|undefined).*(reading|properties)|Cannot read/.test(error)) return '. Das Objekt gibt es nicht; return bh.outline() zeigt, was da ist.';
  return '';
}

async function scriptImages(ctx: ToolContext, paths: string[] = []): Promise<Record<string, ScriptImage>> {
  const out: Record<string, ScriptImage> = {};
  for (const [path, bytes] of Object.entries(await loadImages(ctx, paths))) {
    const size = ctx.services.documents?.imageSize?.(bytes);
    if (!size || !/^(PNG|JPEG|GIF)$/.test(size.type)) throw new Error(`${path} ist kein Bild, das Office kennt (PNG, JPEG oder GIF).`);
    out[path] = { url: `data:image/${size.type.toLowerCase()};base64,${bytesToBase64(bytes)}`, width: size.width, height: size.height };
  }
  return out;
}
