/**
 * Arbeiten im geöffneten Dokument: Skripte für den Office-Editor (Euro-Office, Document Builder API) und das Werkzeug OfficeScript.
 */
import { errorResult, type OfficeEditSpec, type Tool, type ToolContext, wordHunks } from '@bh/agent-core';
import { basename, extname, normalizePath } from '@bh/fs';
import { diffLines } from 'diff';
import { deckProblems, editCheck, lookAt, rangeText } from './office-look.js';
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
 * Weitere Stellen, an denen der Editor falsche oder ungewohnte Angaben übergeht: Eindeutiges übersetzen, sonst den richtigen Aufruf nennen.
 * Läuft innerhalb von COLORS (rgb, fill, cell, B).
 */
const STRICT = `var cellApp = !!Api.GetSheets, slideApp = !!Api.GetPresentation;
  var seq = 0, over = function (p, n, f, id) { var o = p && p !== Object.prototype && p[n]; id = id || ++seq; if (typeof o !== 'function' || (o.__t && o.__t[id])) return; p[n] = function () { return f(o, this, [].slice.call(arguments)); }; p[n].__t = Object.assign({}, o.__t); p[n].__t[id] = 1; p[n].__bh = o.__bh; };
  var regs = [], apply = function (r, k, q) { if (q && (!r.only || r.only.test(k))) r.names.forEach(function (n) { over(q, n, r.f(n), r.id); }); };
  var each = function (names, f, only) { var r = { names: names, f: f, only: only, id: ++seq }; regs.push(r); for (var k in B) apply(r, k, B[k] && B[k].prototype); };
  /* Viele Klassen stehen nicht in AscBuilder (Excel fast alle, auf Folien Zellen und Folien): über ein Beispielobjekt holen. patch ergänzt, was erst später entsteht */
  var proto = function (get) { try { var o = get(), q = o && Object.getPrototypeOf(o); return q === Object.prototype ? null : q; } catch (e) {} };
  var patch = function (k, o) { var q = o && Object.getPrototypeOf(o); regs.forEach(function (r) { apply(r, k, q); }); return o; };
  var found = {}, sample = function (k, get) { var q = proto(get); if (q) found[k] = { prototype: q }; };
  if (cellApp) {
    var a1 = function () { return Api.GetActiveSheet().GetRange('A1'); };
    sample('ApiWorksheet', function () { return Api.GetActiveSheet(); }); sample('ApiRange', a1); sample('ApiValidation', function () { return a1().GetValidation(); }); sample('ApiFormatConditions', function () { return a1().GetFormatConditions(); }); sample('ApiFreezePanes', function () { return Api.GetActiveSheet().FreezePanes; }); sample('ApiFont', function () { return a1().GetCharacters(1, 1).GetFont(); });
  } else if (slideApp) {
    var row = function () { return Api.CreateTable(1, 1).GetRow(0); };
    sample('ApiPresentation', function () { return Api.GetPresentation(); }); sample('ApiSlide', function () { return Api.GetPresentation().GetSlideByIndex(0); }); sample('ApiTableRow', row); sample('ApiTableCell', function () { return row().GetCell(0); });
  }
  B = Object.assign({}, B, found);
  /* „a b“ → { a: erstes, b: erstes } */
  var words = function (spec) { var m = {}; spec.split('|').forEach(function (g) { var w = g.split(' '); w.forEach(function (x) { m[x.toLowerCase()] = w[0]; }); }); return m; };
  var pick = function (v, map, what) { var k = String(v).toLowerCase().replace(/[\\s_-]/g, ''); if (map[k] !== undefined) return map[k]; var all = []; for (var x in map) if (all.indexOf(map[x]) < 0) all.push(map[x]); throw new Error(what + ': „' + v + '“ gibt es nicht. Möglich: ' + all.join(', ') + '.'); };
  var num = function (v, how) { if (typeof v === 'string' && /^\\s*-?\\d+(\\.\\d+)?\\s*$/.test(v)) v = +v; if (typeof v !== 'number' || !isFinite(v)) throw new Error(how + ' Nicht „' + v + '“.'); return v; };
  var bool = function (v) { return typeof v !== 'string' ? v : /^(false|none|nein|0|)$/i.test(v) ? false : /^(true|ja|1)$/i.test(v) ? true : v; };
  var hex = function (v) { return typeof v === 'string' && /^#?[0-9a-f]{6}$/i.test(v.trim()); };
  var cm = function (v, limit) { return typeof v === 'number' && v !== 0 && Math.abs(v) < limit ? Math.round(v * 360000) : v; };
  /* Liefert der Editor hier false, ist nichts passiert */
  each(['SetStyle', 'SetVerticalAlign', 'SetVerticalTextAlign', 'SetSpacingLine', 'SetOutlineLvl', 'SetTabs', 'SetRotation', 'SetWrappingStyle', 'SetHAlign', 'SetVAlign', 'SetLegendPos', 'SetAlignHorizontal', 'SetAlignVertical', 'SetCellPr', 'SetTextPr', 'SetLine', 'SetOutLine', 'MoveTo', 'RemoveSlides', 'RemoveObject', 'AddObject', 'AddElement', 'Push', 'RemoveElement', 'AddComment', 'MergeCells'], function (n) { return function (o, self, a) { var r = o.apply(self, a); if (r === false || (r === null && /^(AddComment|MergeCells)$/.test(n))) throw new Error(n + ' hat nicht geklappt: Der Editor hat den Aufruf abgelehnt. Prüfe Nummern und Argumente.'); return r; }; });
  var side = words('top oben|center centre middle mitte mittig zentriert|bottom unten');
  each(['SetVerticalAlign', 'SetVerticalTextAlign', 'SetAlignVertical'], function (n) { return function (o, self, a) { a[0] = pick(a[0], n === 'SetAlignVertical' ? words('top oben|center centre middle mitte mittig zentriert|bottom unten|justify|distributed') : side, n); return o.apply(self, a); }; });
  each(['SetLegendPos'], function (n) { return function (o, self, a) { a[0] = pick(a[0] || 'none', words('none keine false|left links l|top oben t|right rechts r|bottom unten b'), n); return o.apply(self, a); }; });
  each(['SetBold', 'SetItalic', 'SetCaps', 'SetSmallCaps', 'SetStrikeout', 'SetDoubleStrikeout', 'SetUnderline', 'SetWrap', 'SetTableHeader'], function () { return function (o, self, a) { a[0] = bool(a[0]); return o.apply(self, a); }; });
  each(['SetFontSize'], function (n) { return function (o, self, a) { a[0] = num(a[0], cellApp ? 'SetFontSize braucht eine Zahl in pt, z. B. SetFontSize(14).' : 'SetFontSize zählt in halben Punkten: 14 pt = SetFontSize(28).'); return o.apply(self, a); }; });
  /* Linien und Formen: Zahlen unter 100 EMU wären unsichtbar, gemeint sind pt bzw. cm */
  over(Api, 'CreateStroke', function (o, self, a) { if (typeof a[0] === 'number' && a[0] > 0 && a[0] < 100) a[0] = Math.round(a[0] * 12700); return o.apply(self, a); });
  over(Api, 'CreateShape', function (o, self, a) { var t = { rectangle: 'rect', square: 'rect', roundedrectangle: 'roundRect', roundrectangle: 'roundRect', circle: 'ellipse', oval: 'ellipse' }[String(a[0]).toLowerCase()]; if (t) a[0] = t; a[1] = cm(a[1], 100); a[2] = cm(a[2], 100); return o.apply(self, a); });
  over(Api, 'CreateImage', function (o, self, a) { a[1] = cm(a[1], 100); a[2] = cm(a[2], 100); return o.apply(self, a); });
  over(Api, 'CreateChart', function (o, self, a) { if (a[0] === 'column') a[0] = 'bar'; var c = o.apply(self, a); if (!c) throw new Error('CreateChart hat nicht geklappt. Nimm bh.chart.'); return c; });
  each(['SetLine', 'SetOutLine'], function () { return function (o, self, a) { var v = a[0]; if (self.GetClassType && self.GetClassType() === 'table') throw new Error('Rahmen einer Tabelle: bh.format(tabelle, {line: "#1B5E20", lineWidth: 2}).'); if (!v || /^(none|keine?)$/i.test(v)) a[0] = Api.CreateStroke(0, Api.CreateNoFill()); else if (hex(v)) a[0] = Api.CreateStroke(12700, fill(v)); return o.apply(self, a); }; });
  /* Der Editor nimmt den n-ten schon gestalteten Punkt statt Punkt n. Also den richtigen selbst heraussuchen */
  each(['SetDataPointFill', 'SetDataPointOutLine'], function () { return function (o, self, a) {
    var l = self.Chart && self.Chart.getAllSeries ? self.Chart.getAllSeries().filter(function (s) { return s.idx === a[1]; })[0] : null, d = l && l.dPt; if (!d || !d.length) return o.apply(self, a);
    if (!l.getNumPts || !(a[2] >= 0 && a[2] < l.getNumPts().length)) return false;
    for (var i = 0; i < d.length; i++) if (d[i].idx === a[2]) { if (!d[i].spPr) break; l.dPt = [d[i]]; l.dPt[a[2]] = d[i]; try { return o.apply(self, a); } finally { l.dPt = d; } }
    l.dPt = []; try { return o.apply(self, a); } finally { l.dPt = d.filter(function (x) { return x.idx !== a[2]; }).concat(l.dPt).sort(function (x, y) { return x.idx - y.idx; }); }
  }; });
  each(['SetSeriesFill', 'SetDataPointFill', 'SetTitleFill', 'SetLegendFill'], function (n) { return function (o, self, a) { if (typeof a[0] === 'number' && hex(a[1])) a = [a[1], a[0]].concat(a.slice(2)); a[0] = fill(a[0]);
    /* Bei nur einer Reihe (Kreis) reicht die Nummer des Punktes */
    if (n === 'SetDataPointFill' && a.length === 2 && self.GetAllSeries && self.GetAllSeries().length === 1) a = [a[0], 0, a[1]];
    /* Ohne Nummer sind alle Reihen gemeint */
    if (n === 'SetSeriesFill' && a.length === 1) { for (var i = 0; i < 50 && o.call(self, a[0], i); i++); if (i) return true; }
    var r = o.apply(self, a); if (r === false) { var has = ''; try { has = ' Dieses Diagramm (' + self.GetChartType() + ') hat ' + self.GetAllSeries().length + ' Reihe(n).'; } catch (e) {} throw new Error(n + ' hat nicht geklappt: ' + (n === 'SetSeriesFill' ? 'SetSeriesFill("#RRGGBB", reihe ab 0).' + has : n === 'SetDataPointFill' ? 'SetDataPointFill("#RRGGBB", reihe ab 0, punkt ab 0).' + has : 'Farbe als "#RRGGBB".')); } return r; }; });
  /* Beschriftungen an Säulen und Kreissegmenten haben ein eigenes Format, das die API nicht erreicht. Nur Kreis-/Ringdiagramme wechseln zwischen Anteil (%) und Wert */
  var isRound = function (self) { var ct = self && self.GetChartType ? String(self.GetChartType()) : ''; return !ct || /^(pie|doughnut|ofpie)/i.test(ct); };
  var relabel = function (l, f, round) { if (l && l.numFmt && (l.numFmt.setFormatCode || 'formatCode' in l.numFmt)) { if (l.numFmt.setFormatCode) l.numFmt.setFormatCode(f); else l.numFmt.formatCode = f; if (l.numFmt.setSourceLinked) l.numFmt.setSourceLinked(false); else l.numFmt.sourceLinked = false; if (l.setShowVal && (l.showPercent || l.showVal)) { var part = !!round && /%/.test(f) && l.showPercent; if (l.setShowPercent) l.setShowPercent(!!part); l.setShowVal(!part); } return true; } return false; };
  /* Nach größeren Werten oder längerem Format (z. B. T€ → €) Schrift der Säulenbeschriftungen nachregeln, sonst laufen sie ineinander */
  var fitLabels = function (self) {
    var c = self.Chart; if (!c || !c.getAllSeries) return;
    var ct = self.GetChartType ? String(self.GetChartType()) : ''; if (ct && ct !== 'bar' && ct !== 'barStacked' && ct !== 'barPerc') return;
    var w = self.GetWidth ? self.GetWidth() / 360000 : 0; if (!(w > 1)) return;
    var ss = c.getAllSeries(), cats = 0, longest = 0, cur = 0;
    ss.forEach(function (s) {
      var l = s.dLbls; if (!l || !l.showVal) return;
      var pts = s.getNumPts ? s.getNumPts() : []; if (pts.length > cats) cats = pts.length;
      var f = (l.numFmt && l.numFmt.formatCode) || '#,##0', dec = (/\\.(0+)/.exec(f) || ['', ''])[1].length;
      var unit = f.replace(/\\[[^\\]]*\\]/g, '').replace(/[0#.,;\\\\-]/g, '').replace(/"/g, '').trim();
      pts.forEach(function (x) { var v = x && x.val !== undefined ? +x.val : +x; if (!isFinite(v)) return; var n = String(Math.abs(Math.round(v))).replace(/\\B(?=(\\d{3})+(?!\\d))/g, '.').length + (v < 0 ? 1 : 0) + (dec ? dec + 1 : 0) + (unit ? unit.length + 1 : 0); if (n > longest) longest = n; });
      var ps = l.txPr && l.txPr.content && l.txPr.content.Content;
      if (ps) ps.forEach(function (p) { var sz = p.Pr && p.Pr.DefaultRunPr && p.Pr.DefaultRunPr.FontSize; if (sz > cur) cur = sz; });
    });
    if (!cats || !longest) return;
    var room = ((w / 2.54) * 72 * 0.85) / (cats * (ss.length + 0.65));
    var best = Math.floor((room / (longest * 0.64)) * 2) / 2;
    if (cur && best >= cur) return;
    if (best >= 7.5) {
      ss.forEach(function (s) { var ps = s.dLbls && s.dLbls.txPr && s.dLbls.txPr.content && s.dLbls.txPr.content.Content; if (ps) ps.forEach(function (p) { var dr = p.Pr && p.Pr.DefaultRunPr; if (dr) { if (dr.SetFontSize) dr.SetFontSize(best); else dr.FontSize = best; } }); });
    } else {
      ss.forEach(function (s) { if (s.dLbls && s.dLbls.setShowVal) s.dLbls.setShowVal(false); });
      var va = c.chart && c.chart.plotArea && c.chart.plotArea.valAx; if (va && va.bDelete) va.bDelete = false;
    }
  };
  var kilo = /T€|T\\$|TEUR|Tsd|Tausend|Mio|Mrd|Million|Milliard/i;
  each(['SetTitle'], function () { return function (o, self, a) { if (typeof a[0] === 'string' && a[1] === undefined) a = [a[0], 14]; return o.apply(self, a); }; });
  each(['SetSeriaName'], function () { return function (o, self, a) { if (typeof a[0] === 'number' && typeof a[1] === 'string') a = [a[1], a[0]]; var r = o.apply(self, a); if (self.Chart && self.Chart.handleUpdateInternalChart) self.Chart.handleUpdateInternalChart(); return r; }; });
  each(['SetSeriaValues'], function () { return function (o, self, a) { if (typeof a[0] === 'number' && Array.isArray(a[1])) a = [a[1], a[0]]; var r = o.apply(self, a); if (r !== false && self.Chart) { self.Chart.bhValues = true; fitLabels(self); if (self.Chart.handleUpdateInternalChart) self.Chart.handleUpdateInternalChart(); } return r; }; });
  each(['SetSeriaNumFormat', 'SetDataPointNumFormat'], function (n) { return function (o, self, a) { if (n === 'SetSeriaNumFormat' && typeof a[0] === 'number' && typeof a[1] === 'string') a = [a[1], a[0]]; var c = self.Chart;
    /* Aus 420 T€ dürfen nicht 420 € werden */
    if (c && c.getAllSeries && typeof a[0] === 'string' && !kilo.test(a[0]) && !/%/.test(a[0]) && !c.bhValues) c.getAllSeries().forEach(function (s) { var f = s.dLbls && s.dLbls.numFmt && s.dLbls.numFmt.formatCode, u = f && kilo.exec(f); if (u) throw new Error('Die Werte stehen in ' + u[0] + ' und wären mit diesem Format falsch. Rechne sie zuerst für jede Reihe um, z. B. diagramm.SetSeriaValues([420000, 480000], 0), dann das Format setzen und Texte wie „in ' + u[0] + '“ auf der Folie anpassen. Oder behalte die Einheit im Format.'); });
    var r = o.apply(self, a); if (!c || !c.getAllSeries || typeof a[0] !== 'string') return r;
    var point = n === 'SetDataPointNumFormat', round = isRound(self);
    c.getAllSeries().forEach(function (s) { var l = s.dLbls; if (!l || (a[1] !== undefined && s.idx !== a[1])) return; if (!point && relabel(l, a[0], round)) r = true; (l.dLbl || []).forEach(function (x) { if ((!point || x.idx === a[2]) && relabel(x, a[0], round)) r = true; }); });
    fitLabels(self);
    if (c.handleUpdateInternalChart) c.handleUpdateInternalChart(); return r; }; });
  each(['SetAxieNumFormat'], function () { return function (o, self, a) { if (a.length === 1 && typeof a[0] === 'string') { ['left', 'right', 'bottom', 'top'].forEach(function (ax) { try { o.call(self, a[0], ax); } catch (e) {} }); return true; } return o.apply(self, a); }; });
  /* Ein Wert allein heißt an oder aus. Der Editor ändert dabei nicht, was an den Reihen selbst eingestellt ist */
  each(['SetShowDataLabels'], function () { return function (o, self, a) { var c = self.Chart, r = a.length > 1 ? o.apply(self, a) : true; if (!c || !c.getAllSeries) return o.apply(self, a);
    if (a.length === 1) { var bare = c.getAllSeries().some(function (s) { return !s.dLbls; }); if (bare) o.call(self, false, false, !!a[0], false); }
    var round = isRound(self);
    c.getAllSeries().forEach(function (s) { var l = s.dLbls; if (!l || !l.setShowVal) return; [l].concat(l.dLbl || []).forEach(function (x) { var part = a.length === 1 && round && x.numFmt && /%/.test(x.numFmt.formatCode); if (a.length > 1) { x.setShowSerName(!!a[0]); x.setShowCatName(!!a[1]); } x.setShowVal(a.length > 1 ? !!a[2] : !!a[0] && !part); x.setShowPercent(a.length > 1 ? !!a[3] : !!a[0] && part); }); });
    if (c.handleUpdateInternalChart) c.handleUpdateInternalChart(); return r; }; });
  /* Einzelne Punkte und Reihen zeichnet der offene Editor sonst erst nach dem nächsten Öffnen neu */
  each(['SetSeriesFill', 'SetSeriesOutLine', 'SetDataPointFill', 'SetDataPointOutLine', 'SetMarkerFill', 'SetMarkerOutLine'], function () { return function (o, self, a) { var r = o.apply(self, a), c = self.Chart; if (c && c.handleUpdateInternalChart) c.handleUpdateInternalChart(); return r; }; });
  if (slideApp || cellApp) each(['SetPosition', 'SetSize', 'SetPosX', 'SetPosY', 'SetPaddings'], function (n) { return function (o, self, a) {
    if (!a.every(function (v) { return typeof v === 'number' && isFinite(v); }) || (n === 'SetPosition' && a.length !== 2)) throw new Error(n + ' braucht Zahlen in cm, z. B. ' + (n === 'SetSize' ? 'SetSize(10, 5)' : n === 'SetPosition' ? 'SetPosition(2, 4)' + (cellApp ? '; nach Spalte und Zeile legt bh.chart ein Diagramm' : '') : n + '(2)') + '.');
    if (slideApp && n !== 'SetPaddings' && a.some(function (v) { return Math.abs(v) > 150 && Math.abs(v) < 1000; })) throw new Error(n + ' zählt in cm (die Folie ist etwa 34 × 19 cm groß).');
    var limit = n === 'SetPosition' || n === 'SetSize' ? 1000 : 100;
    return o.apply(self, a.map(function (v) { return cm(v, limit); })); }; });
  if (cellApp) {
    var api = function (c) { return c ? cell.call(Api, c[0], c[1], c[2]) : null; };
    var paintCell = function (o, self, a) { var v = a[0]; if (v === null || /^(no ?fill|none|keine?)$/i.test(v)) a[0] = 'No Fill'; else if (rgb(v) && !v.color) a[0] = api(rgb(v)); return o.apply(self, a); };
    each(['SetFillColor', 'SetFontColor'], function () { return paintCell; }, /^Api(Range|FormatCondition)$/);
    over(B.ApiFont && B.ApiFont.prototype, 'SetColor', function (o, self, a) { var c = a.length === 3 ? a : a[0] && !a[0].color && rgb(a[0]); return o.apply(self, c ? [api(c)] : a); });
    /* Zahlenformate auf Englisch; deutsche Schreibweise übersetzen, Wörter wie „currency“ würden Buchstabe für Buchstabe gedeutet */
    each(['SetNumberFormat'], function () { return function (o, self, a) { var f = a[0], ex = 'z. B. "#,##0.00 €", "0.0%" oder "dd.mm.yyyy".'; if (typeof f !== 'string') throw new Error('SetNumberFormat braucht ein Format als Text, ' + ex);
      if (/^(standard|allgemein|general)$/i.test(f)) f = 'General'; else if (/^text$/i.test(f)) f = '@';
      else if (/^(currency|währung|accounting|buchhaltung|percent|prozent|number|zahl|date|datum|euro)$/i.test(f)) throw new Error('„' + f + '“ ist kein Zahlenformat. Schreib das Muster, ' + ex);
      else if (/TT|JJ/i.test(f) && !/["\\[]/.test(f)) f = f.replace(/T/gi, 'd').replace(/J/gi, 'y').replace(/M/g, 'm');
      else if (/\\.##0|(^|[^#,])0,0{1,2}(?![0#,])/.test(f)) f = f.replace(/"[^"]*"|\\[[^\\]]*\\]|[.,]/g, function (x) { return x === '.' ? ',' : x === ',' ? '.' : x; });
      return o.call(self, f); }; });
    each(['SetAlignHorizontal'], function (n) { return function (o, self, a) { a[0] = pick(a[0], words('left links|right rechts|center centre middle zentriert mitte mittig|justify block blocksatz'), n); return o.apply(self, a); }; });
    var edges = ['Top', 'Bottom', 'Left', 'Right'], places = words('Bottom unten|Top oben|Left links|Right rechts|InsideHorizontal|InsideVertical|DiagonalDown|DiagonalUp|All alle|Outline outside around außen|Inside innen');
    var lines = words('Thin solid single continuous dünn|Medium|Thick dick|Double doppelt|Dotted|Dashed|Hair|DashDot|DashDotDot|MediumDashed|MediumDashDot|MediumDashDotDot|SlantDashDot|None keine');
    each(['SetBorders'], function () { return function (o, self, a) { var at = pick(a[0], places, 'SetBorders (Lage)'), line = pick(a[1] || 'Thin', lines, 'SetBorders (Linie)'), c = a[2] && a[2].color ? a[2] : api(rgb(a[2] || '#000000'));
      var all = at === 'All' ? edges.concat('InsideHorizontal', 'InsideVertical') : at === 'Outline' ? edges : at === 'Inside' ? ['InsideHorizontal', 'InsideVertical'] : [at];
      all.forEach(function (x) { o.call(self, x, line, c); }); return true; }; });
    var order = words('xlAscending ascending asc aufsteigend|xlDescending descending desc absteigend');
    each(['SetSort'], function () { return function (o, self, a) { [1, 3, 5].forEach(function (i) { if (a[i] !== undefined && a[i] !== null) a[i] = pick(a[i], order, 'SetSort'); }); if (typeof a[0] === 'number') throw new Error('SetSort braucht als Schlüssel eine Zelle: SetSort("B2", "xlDescending").'); if (a[6] !== undefined && a[6] !== null) a[6] = pick(a[6] === true ? 'yes' : a[6] === false ? 'no' : a[6], words('xlYes yes ja|xlNo no nein'), 'SetSort (Kopfzeile)'); return o.apply(self, a); }; });
    /* Werte: was still zu #N/A, „[object Object]“ oder Text würde */
    var typed = function (v) { if (v === null) return { v: '' }; if (v === undefined || v !== v || (typeof v === 'object' && !(v instanceof Date))) throw new Error('SetValue bekam „' + v + '“. Möglich sind Text, Zahl, true/false, "=Formel" oder eine Liste von Zeilen.');
      var m; if (typeof v !== 'string') return { v: v };
      if ((m = /^\\s*(-?(\\d{1,3}(\\.\\d{3})+|\\d+),\\d{1,2})( ?€)?\\s*$/.exec(v))) return { v: +m[1].replace(/\\./g, '').replace(',', '.'), f: m[4] ? '#,##0.00 €' : null };
      if ((m = /^\\s*(\\d{1,2})\\.(\\d{1,2})\\.(\\d{4})\\s*$/.exec(v))) { var t = Date.UTC(+m[3], m[2] - 1, +m[1]); if (new Date(t).getUTCDate() === +m[1]) return { v: Math.round((t - Date.UTC(1899, 11, 30)) / 86400000), f: 'dd.mm.yyyy' }; }
      return { v: v }; };
    var put = function (o, self, a) { var v = a[0];
      if (v === null) { self.ClearContents(); return true; }
      var list = Array.isArray(v), rows = list ? (v.some(Array.isArray) ? v.map(function (r) { return [].concat(r); }) : [v.slice()]) : [[v]], formats = [];
      if (list) { var h = self.GetRowsCount(), w = self.GetColumnsCount(); if (rows.length === 1 && !v.some(Array.isArray) && w === 1 && h > 1 && v.length === h) rows = v.map(function (x) { return [x]; });
        var wide = Math.max.apply(null, rows.map(function (r) { return r.length; }));
        /* Eine einzelne Zeile darf wie im Editor mehrere Zeilen füllen */
        if (rows.length === 1 && !v.some(Array.isArray) ? wide !== w : rows.length !== h || wide !== w) throw new Error('Der Bereich ' + self.GetAddress(false, false) + ' ist ' + h + ' Zeilen × ' + w + ' Spalten groß, die Liste ' + rows.length + ' × ' + wide + '. Nimm den passenden Bereich.'); }
      /* Als Text formatierte Zellen behalten Text */
      var asText = /^@$/.test(self.GetNumberFormat());
      var out = rows.map(function (r, i) { return r.map(function (x, k) { var t = asText && typeof x === 'string' ? { v: x } : typed(x); if (t.f) formats.push([i, k, t.f]); return t.v; }); });
      var r = o.call(self, list ? (v.some(Array.isArray) || out.length > 1 ? out : out[0]) : out[0][0]);
      if (r === false) throw new Error('SetValue hat nicht geklappt (Blatt geschützt?).');
      formats.forEach(function (x) { var c = list || self.GetCount() > 1 ? (list ? self.GetCells(x[0] + 1, x[1] + 1) : self) : self; if (/^General$/i.test(c.GetNumberFormat())) c.SetNumberFormat(x[2]); });
      rows.forEach(function (row, i) { row.forEach(function (x, k) { if (typeof x === 'string' && x.length > 1 && x.charAt(0) === '=' && !(list ? self.GetCells(i + 1, k + 1) : self).GetFormula()) throw new Error('Die Formel „' + x + '“ nimmt Excel nicht an. Englisch schreiben: Dezimalpunkt, Komma zwischen den Argumenten.'); }); });
      return r; };
    over(B.ApiRange && B.ApiRange.prototype, 'SetValue', put);
    var R = B.ApiRange && B.ApiRange.prototype;
    if (R) ['values', 'formulas', 'Formula', 'Bold', 'Italic'].forEach(function (n) { var d = Object.getOwnPropertyDescriptor(R, n); if (d && (d.set || !d.configurable)) return; Object.defineProperty(R, n, { configurable: true, get: d && d.get, set: function (v) { if (n === 'Bold' || n === 'Italic') this['Set' + n](v); else this.SetValue(v); } }); });
    /* Find("Text") liefert sonst immer null; Replace wirkt erst nach dem Skript und nur einmal */
    over(R, 'Find', function (o, self, a) { return a.length === 1 && typeof a[0] !== 'object' ? o.call(self, { What: String(a[0]) }) : o.apply(self, a); });
    ['SetColumnWidth', 'SetRowHeight'].forEach(function (n) { over(R, n, function (o, self, a) { if (a.length !== 1) throw new Error('bereich.' + n + ' nimmt nur das Maß, z. B. GetRange("B1").' + n + '(20). Mit Nummer ab 0 geht es am Blatt: blatt.' + n + '(1, 20).'); return o.apply(self, a); }); });
    /* range.GetCells() ist kein Feld: Eine Schleife über .length liefe nie, ohne zu klagen */
    if (R && !('length' in R)) Object.defineProperty(R, 'length', { configurable: true, get: function () { throw new Error('Ein Bereich ist keine Liste: bereich.ForEach(function (zelle) { … }), Rahmen um alle Zellen: bereich.SetBorders("All", "Thin", "#000000").'); } });
    over(R, 'Replace', function (o, self, a) { var p = a[0] && typeof a[0] === 'object' ? a[0] : { What: a[0], Replacement: a[1], LookAt: a[2], MatchCase: a[5], ReplaceAll: a[6] };
      if (typeof p.What !== 'string' || !p.What || p.Replacement === undefined) throw new Error('So geht es: Replace("alt", "neu").');
      var used = /([A-Z]+)(\\d+)$/.exec(self.GetWorksheet().GetUsedRange().GetAddress(false, false)), lastRow = +used[2], at = self.GetRow(), n = 0, what = p.MatchCase ? p.What : p.What.toLowerCase();
      var height = Math.min(self.GetRowsCount(), Math.max(1, lastRow - at + 1)), width = Math.min(self.GetColumnsCount(), 200);
      for (var i = 1; i <= height; i++) for (var k = 1; k <= width; k++) { var c = self.GetCells(i, k), text = String(c.GetFormula()), low = p.MatchCase ? text : text.toLowerCase(), j = low.indexOf(what); if (j < 0 || (p.LookAt === 'xlWhole' && low !== what) || (n && p.ReplaceAll === false)) continue; var next = '', from = 0; for (; j >= 0; j = p.ReplaceAll === false ? -1 : low.indexOf(what, from)) { next += text.slice(from, j) + p.Replacement; from = j + what.length; } c.SetValue(next + text.slice(from)); n++; }
      if (!n) throw new Error('„' + p.What + '“ steht nicht im Bereich, nichts ersetzt.'); return true; });
    over(B.ApiFreezePanes && B.ApiFreezePanes.prototype, 'FreezeAt', function (o, self, a) { if (typeof a[0] === 'string') a[0] = Api.GetSheet(self.ws.getName()).GetRange(a[0]); return o.apply(self, a); });
    var rel = words('xlGreater > greater greaterthan größer|xlLess < less lessthan kleiner|xlEqual = == equal gleich|xlGreaterEqual >= greaterequal greaterthanorequal|xlLessEqual <= lessequal lessthanorequal|xlNotEqual <> != notequal ungleich|xlBetween between zwischen|xlNotBetween notbetween|xlBeginsWith beginswith|xlEndsWith endswith|xlContains contains enthält|xlNotContains notcontains');
    over(B.ApiFormatConditions && B.ApiFormatConditions.prototype, 'Add', function (o, self, a) { a[0] = pick(a[0], words('xlCellValue cellvalue|xlExpression expression formula|xlTop10 top10|xlAboveAverageCondition aboveaverage|xlUniqueValues uniquevalues|xlTextString textstring text|xlBlanksCondition blanks|xlTimePeriod timeperiod|xlErrorsCondition errors|xlNoErrorsCondition noerrors|xlColorScale colorscale|xlDatabar databar|xlIconSets iconsets'), 'FormatConditions.Add (Art)'); if (a[1] !== undefined && a[1] !== null && /^xl(CellValue|TextString)$/.test(a[0])) a[1] = pick(a[1], rel, 'FormatConditions.Add (Vergleich)'); var r = o.apply(self, a); if (!r) throw new Error('FormatConditions.Add hat nicht geklappt: Add("xlCellValue", "xlGreater", "10").'); return patch('ApiFormatCondition', r); });
    over(B.ApiValidation && B.ApiValidation.prototype, 'Add', function (o, self, a) { a[0] = pick(a[0], words('xlValidateList list liste|xlValidateWholeNumber wholenumber whole ganzzahl|xlValidateDecimal decimal number dezimal|xlValidateDate date datum|xlValidateTime time|xlValidateTextLength textlength|xlValidateCustom custom|xlValidateInputOnly inputonly'), 'Validation.Add (Art)'); if (a[1]) a[1] = pick(a[1], words('xlValidAlertStop stop|xlValidAlertWarning warning|xlValidAlertInformation information'), 'Validation.Add (Meldung)'); if (a[2]) a[2] = pick(a[2], rel, 'Validation.Add (Vergleich)'); if (a[0] === 'xlValidateList') { if (Array.isArray(a[3])) a[3] = a[3].join(','); else if (typeof a[3] === 'string' && a[3].indexOf(',') < 0 && a[3].charAt(0) !== '=') a[3] = a[3].replace(/;/g, ','); } var r = o.apply(self, a); if (r === null) throw new Error('Validation.Add hat nicht geklappt.'); return r; });
    var S = B.ApiWorksheet && B.ApiWorksheet.prototype;
    [R, S].forEach(function (q) { if (q && !q.SetFreezePanes) q.SetFreezePanes = function () { throw new Error('Fixieren: Api.GetActiveSheet().FreezePanes.FreezeRows(1), Spalten mit FreezeColumns(1).'); }; });
    /* Excel-ApiChart hat im Editor kein SetSeriaNumFormat: hier nachreichen, damit bh.format(c, {number}) und bh.numbers auch in Excel die Datenbeschriftungen formatieren */
    var patchChart = function (c) {
      var P = c && Object.getPrototypeOf(c);
      if (P && !P.SetSeriaNumFormat) P.SetSeriaNumFormat = function (f, idx) {
        if (typeof f === 'number' && typeof idx === 'string') { var t = f; f = idx; idx = t; }
        var ch = this.Chart; if (!ch || !ch.getAllSeries || typeof f !== 'string') return false;
        var ok = false, round = isRound(this);
        ch.getAllSeries().forEach(function (s) { var l = s.dLbls; if (!l || (idx !== undefined && s.idx !== idx)) return; if (relabel(l, f, round)) ok = true; (l.dLbl || []).forEach(function (x) { if (relabel(x, f, round)) ok = true; }); });
        fitLabels(this);
        if (ch.handleUpdateInternalChart) ch.handleUpdateInternalChart();
        return ok;
      };
      return patch('ApiChart', c);
    };
    over(S, 'AddChart', function (o, self, a) { return patchChart(o.apply(self, a)); });
    over(S, 'GetAllCharts', function (o, self, a) { var l = o.apply(self, a); if (l[0]) patchChart(l[0]); return l; });
    over(S, 'SetName', function (o, self, a) { var n = a[0]; if (typeof n !== 'string' || !n.trim() || n.length > 31 || /[\\[\\]:*?\\/\\\\]/.test(n)) throw new Error('Ungültiger Blattname: höchstens 31 Zeichen, ohne [ ] : * ? / \\\\.'); if (Api.GetSheets().some(function (x) { return x.GetName().toLowerCase() === n.toLowerCase() && x.GetIndex() !== self.GetIndex(); })) throw new Error('Ein Blatt „' + n + '“ gibt es schon.'); return o.apply(self, a); });
    over(S, 'SetPageOrientation', function (o, self, a) { a[0] = pick(a[0], words('xlLandscape landscape quer querformat|xlPortrait portrait hoch hochformat'), 'SetPageOrientation'); return o.apply(self, a); });
    ['SetLeftMargin', 'SetRightMargin', 'SetTopMargin', 'SetBottomMargin'].forEach(function (n) { over(S, n, function (o, self, a) { return o.call(self, num(a[0], n + ' zählt in Punkt als Zahl (1 cm = 28).')); }); });
    over(S, 'SetColumnWidth', function (o, self, a) { var w = num(a[1], 'SetColumnWidth(spalte, breite) braucht die Breite als Zahl.'), m = typeof a[0] === 'string' && /^([A-Z]{1,3})(:([A-Z]{1,3}))?$/i.exec(a[0]); var col = function (x) { return x.toUpperCase().split('').reduce(function (s, c) { return s * 26 + c.charCodeAt(0) - 64; }, 0) - 1; }; if (!m) return o.call(self, num(a[0], 'SetColumnWidth: Spalte als Buchstabe ("B") oder Nummer ab 0.'), w); for (var i = col(m[1]); i <= col(m[3] || m[1]); i++) o.call(self, i, w); });
    over(S, 'SetRowHeight', function (o, self, a) { if (typeof a[0] !== 'number') throw new Error('SetRowHeight(zeile, höhe): Zeile als Nummer ab 0 (Zeile 1 = 0), oder GetRange("A1").SetRowHeight(20).'); return o.call(self, a[0], num(a[1], 'SetRowHeight braucht die Höhe als Zahl.')); });
    return;
  }
  /* Word und PowerPoint */
  for (var k in B) if (B[k] && B[k].prototype && B[k].prototype.GetClassType) also(B[k].prototype, 'GetClass', B[k].prototype.GetClassType);
  if (B.ApiTable && !slideApp) also(B.ApiTable.prototype, 'GetText', function () { var o = []; for (var r = 0; r < this.GetRowsCount(); r++) for (var w = this.GetRow(r), c = 0; c < w.GetCellsCount(); c++) o.push(w.GetCell(c).GetContent().GetText().trim()); return o.join(' | '); });
  var jc = words('left links start|right rechts end|center centre middle centered zentriert mitte mittig|both justify justified block blocksatz');
  each(['SetJc'], function () { return function (o, self, a) { a[0] = pick(a[0], jc, 'SetJc'); if (a[0] === 'both' && /^table/.test(self.GetClassType && self.GetClassType())) throw new Error('SetJc an einer Tabelle: left, center oder right.'); return o.apply(self, a); }; });
  /* Über 55 cm hinaus reicht keine Seite: Dann war es die Einheit von PowerPoint (360000 = 1 cm) */
  var emu = function (v) { return Math.abs(v) > 31680 ? Math.round(v / 635) : v; };
  var twips = function (n) { return function (o, self, a) { if (a[0] !== undefined) { a[0] = num(a[0], n + ' zählt in Zwanzigstel Punkt: 6 pt = 120, 1 cm = 567.'); if (a[0] !== 0 && Math.abs(a[0]) < 20) throw new Error(n + '(' + a[0] + ') wäre unter 1 pt. Es zählt in Zwanzigstel Punkt: 6 pt = 120, 1 cm = 567.'); a[0] = emu(a[0]); } return o.apply(self, a); }; };
  each(['SetSpacingBefore', 'SetSpacingAfter', 'SetIndLeft', 'SetIndRight', 'SetIndFirstLine'], twips);
  var HOW = 'SetSpacingLine(wert, regel): 1,5-zeilig ist SetSpacingLine(360, "auto"), genau 18 pt SetSpacingLine(360, "exact").';
  each(['SetSpacingLine'], function () { return function (o, self, a) { var v = num(a[0], HOW), rule = a[1] === undefined ? undefined : pick(a[1], { auto: 'auto', multiple: 'auto', mehrfach: 'auto', exact: 'exact', exactly: 'exact', genau: 'exact', atleast: 'atLeast', mindestens: 'atLeast' }, 'SetSpacingLine'); if (v > 0 && v <= 5 && (rule === undefined || rule === 'auto')) { v = Math.round(v * 240); rule = 'auto'; } /* ohne Regel gilt wie in Word das Vielfache */ if (v >= 240 && rule === undefined) rule = 'auto'; if (rule === undefined || v <= 5) throw new Error(HOW); return o.call(self, v, rule); }; });
  /* SetSpacing ist der Buchstabenabstand; mit einem Objekt sind Absatz und Zeile gemeint */
  each(['SetSpacing'], function () { return function (o, self, a) { var v = a[0]; if (!v || typeof v !== 'object') return o.apply(self, a); if (!self.SetSpacingAfter) throw new Error('Absatzabstände gehören an den Absatz, nicht an den Text.'); for (var k in v) if (!/^(before|after|line|lineRule|lineSpacing)$/.test(k)) throw new Error('SetSpacing kennt „' + k + '“ nicht, nur {before, after, line} in Zwanzigstel Punkt.'); if (v.before !== undefined) self.SetSpacingBefore(+v.before); if (v.after !== undefined) self.SetSpacingAfter(+v.after); var l = v.line !== undefined ? v.line : v.lineSpacing; if (l !== undefined) self.SetSpacingLine(+l, v.lineRule || 'auto'); return true; }; }, /^ApiParagraph$/);
  each(['AddText'], function () { return function (o, self, a) { if (typeof a[0] === 'number' || typeof a[0] === 'boolean') a[0] = String(a[0]); if (typeof a[0] !== 'string') throw new Error('AddText braucht einen Text.'); return o.apply(self, a); }; }, /^Api(Paragraph|Run|Range)$/);
  var marks = words('black schwarz|blue blau|cyan|green grün|magenta|red rot|yellow gelb|white weiß|darkBlue|darkCyan|darkGreen|darkMagenta|darkRed|darkYellow|darkGray|lightGray|none keine false');
  var shades = { '000000': 'black', '0000ff': 'blue', '00ffff': 'cyan', '00ff00': 'green', 'ff00ff': 'magenta', 'ff0000': 'red', 'ffff00': 'yellow', 'ffffff': 'white' };
  each(['SetHighlight'], function () { return function (o, self, a) { var v = a[0] || 'none'; a[0] = (hex(v) && shades[v.replace('#', '').toLowerCase()]) || pick(v, marks, 'SetHighlight kennt nur Namen (eigene Farbe: SetShd("clear", "#RRGGBB"))'); return o.apply(self, a); }; });
  each(['SetShd'], function () { return function (o, self, a) { var t = a[0]; if (typeof t === 'string') { if (hex(t)) a = ['clear', t]; else a[0] = pick(t, { clear: 'clear', solid: 'clear', fill: 'clear', nil: 'nil', none: 'nil' }, 'SetShd(art, "#RRGGBB")'); if (hex(a[1])) a = [a[0]].concat(rgb(a[1])); } return o.apply(self, a); }; });
  each(['SetTableBorderTop', 'SetTableBorderBottom', 'SetTableBorderLeft', 'SetTableBorderRight', 'SetTableBorderInsideH', 'SetTableBorderInsideV', 'SetTopBorder', 'SetBottomBorder', 'SetLeftBorder', 'SetRightBorder', 'SetBetweenBorder'], function (n) { return function (o, self, a) { a[0] = pick(a[0], { single: 'single', solid: 'single', thin: 'single', none: 'none', nil: 'none' }, n); if (hex(a[3])) a = a.slice(0, 3).concat(rgb(a[3])); return o.apply(self, a); }; });
  each(['SetCellBorderTop', 'SetCellBorderBottom', 'SetCellBorderLeft', 'SetCellBorderRight'], function (n) { return function (o, self, a) {
    /* In Word zeichnet der Editor Zellrahmen gar nicht */
    if (!slideApp) throw new Error(n + ' wirkt in diesem Editor nicht. Nimm Rahmen für die ganze Tabelle: tabelle.SetTableBorderTop("single", 8, 0, 0, 0, 0), ebenso Bottom, Left, Right, InsideH, InsideV; einzelne Zellen heben sich mit SetShd ab.');
    a[0] = num(a[0], n + '(breite in mm, "#RRGGBB"); in pt: bh.format(zelle, {line: "#RRGGBB", lineWidth: 1}).'); a[1] = fill(a[1] || '#000000'); return o.apply(self, a); }; });
  var measure = function (o, self, a) { var how = 'SetWidth("twips", 2268) sind 4 cm, SetWidth("percent", 50) die halbe Breite.'; if (a.length === 1 && typeof a[0] === 'number' && a[0] > 100) a = ['twips', a[0]]; if (a.length < 2 && a[0] !== 'auto') throw new Error('SetWidth braucht Art und Wert: ' + how); var t = pick(a[0], { twips: 'twips', percent: 'percent', pct: 'percent', '%': 'percent', auto: 'auto', nil: 'nil', cm: 'cm', pt: 'pt' }, 'SetWidth'), v = a[1]; if (t === 'auto' || t === 'nil') return o.call(self, t); v = num(typeof v === 'string' ? v.replace('%', '') : v, how); if (t === 'cm') { v = Math.round(v * 567); t = 'twips'; } else if (t === 'pt') { v *= 20; t = 'twips'; } if (!(v > 0)) throw new Error('Die Breite muss größer als 0 sein. ' + how); return o.call(self, t, t === 'twips' ? emu(v) : v); };
  each(['SetWidth'], function () { return measure; }, /^ApiTable(Cell)?(Pr)?$/);
  each(['SetPageSize'], function () { return function (o, self, a) { var how = 'SetPageSize(breite, höhe, hochformat) in Twips: A4 quer ist SetPageSize(16838, 11906, false).', w = emu(num(a[0], how)), h = emu(num(a[1], how)); if (w < 100 && h < 100) { w = Math.round(w * 567); h = Math.round(h * 567); } var up = bool(a[2]); if (up === false && w < h) { var x = w; w = h; h = x; } return o.call(self, w, h, up); }; });
  each(['SetPageMargins'], function () { return function (o, self, a) { var how = 'SetPageMargins(links, oben, rechts, unten) in Twips (1 cm = 567).'; var v = [0, 1, 2, 3].map(function (i) { return emu(num(a[i], how)); }); if (v.every(function (x) { return x < 30; })) v = v.map(function (x) { return Math.round(x * 567); }); if (self.GetPageWidth && (v[0] + v[2] > self.GetPageWidth() - 1000 || v[1] + v[3] > self.GetPageHeight() - 1000)) throw new Error('Diese Ränder lassen keinen Platz für Text. ' + how); return o.apply(self, v); }; });
  each(['GetHeader', 'GetFooter'], function (n) { return function (o, self, a) { a[0] = pick(a[0] || 'default', words('default primary standard|title first|even'), n); return o.apply(self, a); }; });
  over(B.ApiDocument && B.ApiDocument.prototype, 'CreateNumbering', function (o, self, a) { a[0] = pick(a[0] || 'bullet', words('bullet unordered aufzählung|numbered number decimal ordered nummeriert'), 'CreateNumbering'); return o.apply(self, a); });
  over(B.ApiDocument && B.ApiDocument.prototype, 'SearchAndReplace', function (o, self, a) { var p = typeof a[0] === 'string' ? { searchString: a[0], replaceString: a[1] } : a[0] || {}; if (typeof p.searchString !== 'string' || typeof p.replaceString !== 'string') throw new Error('So geht es: SearchAndReplace({searchString: "alt", replaceString: "neu"}).'); if (!self.Search(p.searchString, p.matchCase !== false).length) throw new Error('„' + p.searchString + '“ steht nicht im Dokument, nichts ersetzt.'); return o.call(self, p); });
  if (slideApp) {
    over(Api, 'CreateNumbering', function (o, self, a) { a[0] = pick(a[0], words('ArabicPeriod arabic decimal number numbered|ArabicParenR|RomanUcPeriod roman|RomanLcPeriod|AlphaUcPeriod alpha|AlphaUcParenR|AlphaLcPeriod|AlphaLcParenR|None'), 'CreateNumbering'); return o.apply(self, a); });
    /* „Kein Punkt“ muss ausdrücklich dastehen, sonst erbt der Absatz den Punkt der Folienvorlage */
    each(['SetNumbering', 'SetNumPr'], function () { return function (o, self, a) { return !a[0] && self.SetBullet ? self.SetBullet(false) : o.apply(self, a); }; });
    each(['SetBullet'], function () { return function (o, self, a) { var v = a[0]; if (!v) a[0] = Api.CreateNumbering('None'); else if (v === true || typeof v === 'string') a[0] = Api.CreateBullet(v === true ? '•' : v); else if (v && !v.Bullet) throw new Error('SetBullet braucht Api.CreateBullet("•") oder null.'); return o.apply(self, a); }; });
    return;
  }
  /* Vorlagen: deutsche Namen und Schreibweisen ohne Leerzeichen; unbekannte liefert der Editor sonst als „Normal“ */
  var german = { 'überschrift': 'heading', titel: 'title', untertitel: 'subtitle', standard: 'normal', 'aufzählungszeichen': 'listbullet', 'aufzählung': 'listbullet', listennummer: 'listnumber', nummerierung: 'listnumber', listenabsatz: 'listparagraph', zitat: 'quote', tabellenraster: 'tablegrid' };
  var key = function (n) { var m = /^(.*?)(\\d*)$/.exec(String(n).toLowerCase().replace(/[\\s_-]/g, '')); return (german[m[1]] || m[1]) + m[2]; };
  var rank = function (n) { var i = [/^normal|^standard/i, /^title|^titel/i, /^subtitle|^untertitel/i, /^(heading|überschrift) ?[1-4]/i, /^list|^aufz/i, /quote|zitat|caption|table grid/i].findIndex(function (r) { return r.test(n); }); return /^(toc|footnote|endnote)/i.test(n) ? 9 : i < 0 ? 7 : i; };
  var docStyles = function (d, type) { return d.GetAllStyles().filter(function (x) { return !type || !x.GetType || x.GetType() === type; }); };
  var style = function (d, v, type) { var l = docStyles(d, type), s = l.filter(function (x) { return x.GetName().toLowerCase() === String(v).toLowerCase(); })[0] || l.filter(function (x) { return key(x.GetName()) === key(v); })[0]; if (!s) throw new Error('Formatvorlage „' + v + '“ gibt es nicht. Vorhanden: ' + (type ? l : docStyles(d, 'paragraph')).map(function (x) { return x.GetName(); }).sort(function (a, b) { return rank(a) - rank(b); }).slice(0, 30).join(', ')); return s; };
  if (B.ApiDocument && B.ApiDocument.prototype.GetAllStyles) over(B.ApiDocument.prototype, 'GetStyle', function (o, self, a) { return style(self, a[0]); });
  each(['SetStyle'], function () { return function (o, self, a) { if (typeof a[0] === 'string') a[0] = style(Api.GetDocument(), a[0], /^table$/.test(self.GetClassType && self.GetClassType()) ? 'table' : 'paragraph'); return o.apply(self, a); }; });`;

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
  /* Nie die Grundklasse aller Objekte ändern */
  var wrap = function (p, n, f) { var o = p && p !== Object.prototype && p[n]; if (typeof o !== 'function' || o.__bh) return; p[n] = function () { return f(o, this, [].slice.call(arguments)); }; p[n].__bh = true; };
  var one = function (o, self, a) { var c = a.length === 1 && rgb(a[0]); return o.apply(self, c || a); };
  var paint = function (n) { return function (o, self, a) { a[0] = n !== 'SetBackground' && (a[0] === null || /^(none|keine?)$/i.test(a[0])) ? Api.CreateNoFill() : fill(a[0]); var r = o.apply(self, a); if (r === false) throw new Error(n + ' hat nicht geklappt. Gib die Farbe als "#RRGGBB" an.'); return r; }; };
  ['CreateShape', 'CreateStroke'].forEach(function (n) { wrap(Api, n, function (o, self, a) { for (var i = 1; i < a.length; i++) if (typeof a[i] === 'string') a[i] = fill(a[i]); return o.apply(self, a); }); });
  var B = typeof AscBuilder === 'undefined' ? {} : AscBuilder;
  for (var k in B) { var p = B[k] && B[k].prototype; if (!p) continue; ['SetColor', 'SetBackgroundColor', 'SetColumnBackgroundColor'].forEach(function (n) { wrap(p, n, one); }); ['SetFill', 'SetTextFill', 'SetBackground'].forEach(function (n) { wrap(p, n, paint(n)); }); }
  try { wrap(Object.getPrototypeOf(Api.GetPresentation().GetSlideByIndex(0)), 'SetBackground', paint('SetBackground')); } catch (e) {}
  /* In Präsentationen zählt der Editor in EMU; kleine Zahlen sind sicher cm */
  if (Api.GetPresentation) for (var k in B) { var q = B[k] && B[k].prototype; if (q) ['SetPosition', 'SetSize'].forEach(function (n) { wrap(q, n, function (o, self, a) { return o.apply(self, a.every(function (v) { return typeof v === 'number' && Math.abs(v) < 1000; }) ? a.map(function (v) { return Math.round(v * 360000); }) : a); }); }); }
  /* Naheliegende Namen, die Modelle erwarten, aber der Editor nicht kennt */
  var also = function (o, n, f) { if (o && o !== Object.prototype && !o[n]) o[n] = f; }, said = function () { var c = this.GetDocContent && this.GetDocContent(); return c ? c.GetText().trim() : ''; }, gone = function () { return this.Delete(); };
  ['ApiParagraph', 'ApiTable', 'ApiDrawing', 'ApiShape'].forEach(function (k) { if (B[k] && B[k].prototype.Delete) also(B[k].prototype, 'Remove', gone); });
  /* Word: Diese Aufrufe lehnt der Editor sonst kommentarlos ab. Vorlagen gehen auch mit Namen; „keine Liste“ entfernt Aufzählung und Einzug */
  if (B.ApiParagraph && B.ApiParaPr && Api.GetDocument && !Api.GetPresentation) (function () {
    var plain = function (o) { var q = o.Paragraph || (o.Parent && o.Parent.Paragraph); if (!q || !q.RemoveNumPr) throw new Error('Das ist kein Absatz.'); q.RemoveNumPr(); var a = o.Paragraph ? o : o.Parent, s = a.GetStyle && a.GetStyle(); if (s && /^(list (bullet|number|paragraph)|listenabsatz|aufzählungszeichen|listennummer)/i.test(s.GetName())) { var n = Api.GetDocument().GetStyle('Normal'); if (n) a.SetStyle(n); } return true; };
    [B.ApiParagraph.prototype, B.ApiParaPr.prototype].forEach(function (p) {
      wrap(p, 'SetStyle', function (o, self, a) { var r = o.apply(self, a), q = self.Paragraph || (self.Parent && self.Parent.Paragraph); if (q && q.RemoveNumPr && a[0] && a[0].GetName && /^(normal|standard)$/i.test(a[0].GetName())) q.RemoveNumPr(); return r; });
      ['SetNumbering', 'SetNumPr', 'SetBullet'].forEach(function (n) { wrap(p, n, function (o, self, a) { if (!a[0]) return plain(self); var r = o.apply(self, a); if (r === false || (n === 'SetBullet' && !a[0].Bullet)) throw new Error(n + ' hat nicht geklappt. Aufzählung: bh.format(absatz, {bullet: true}), keine: {bullet: false}.'); return r; }); });
    });
  })();
  if (Api.GetDocument) try {
    var D = Object.getPrototypeOf(Api.GetDocument());
    also(D, 'GetAllElements', function () { var o = [], n = this.GetElementsCount(); for (var i = 0; i < n; i++) o.push(this.GetElement(i)); return o; });
  } catch (e) {}
  if (Api.GetPresentation) try {
    if (B.ApiDrawing) also(B.ApiDrawing.prototype, 'GetText', said); if (B.ApiShape) also(B.ApiShape.prototype, 'GetText', said);
    var P = Api.GetPresentation(), all = function () { var o = []; for (var i = 0; i < P.GetSlidesCount(); i++) o.push(P.GetSlideByIndex(i)); return o; }, by = function (i) { var n = P.GetSlidesCount(), s = typeof i === 'number' && i > 0 ? P.GetSlideByIndex(i - 1) : null; if (!s) throw new Error('Folie ' + i + ' gibt es nicht: GetSlide zählt wie bh.outline() ab 1 (vorhanden: 1 bis ' + n + '), GetSlideByIndex ab 0.'); return s; };
    /* GetSlide kennt der Editor nicht; es zählt wie bh.… und wie die Folien in der Leiste ab 1 */
    [Object.getPrototypeOf(P), Api].forEach(function (o) { also(o, 'GetSlide', by); also(o, 'GetSlides', all); also(o, 'GetAllSlides', all); });
    var L = Object.getPrototypeOf(P.GetSlideByIndex(0)); also(L, 'GetShapes', function () { return this.GetAllShapes(); }); also(L, 'GetDrawings', function () { return this.GetAllDrawings(); });
    /* Tabellen auf Folien kennen weniger als in Word: Zählen, Zelle holen und Rahmen (Breite in Achtel Punkt wie in Word) nachreichen */
    var T = Object.getPrototypeOf(Api.CreateTable(1, 1)), edge = function (sides, pick) { return function (kind, size, space, r, g, b) { var w = kind === 'none' ? 0 : (size || 8) / 8 * 0.3528, c = typeof r === 'string' ? r : '#' + [r, g, b].map(function (x) { return ('0' + (+x || 0).toString(16)).slice(-2); }).join(''), n = this.GetRowsCount(); for (var i = 0; i < n; i++) { var m = this.GetRow(i).GetCellsCount(); for (var k = 0; k < m; k++) sides.forEach(function (s) { if (!pick || pick(s, i, k, n, m)) this.GetCell(i, k)['SetCellBorder' + s](w, w ? fill(c) : Api.CreateNoFill()); }, this); } return true; }; };
    also(T, 'GetRowsCount', function () { var n = 0; while (this.GetRow(n)) n++; return n; });
    also(T, 'GetColumnsCount', function () { return this.GetRow(0).GetCellsCount(); });
    also(T, 'GetCell', function (r, c) { var w = this.GetRow(r); return w && w.GetCell(c); });
    also(T, 'SetTableBorderTop', edge(['Top'], function (s, i) { return !i; })); also(T, 'SetTableBorderBottom', edge(['Bottom'], function (s, i, k, n) { return i === n - 1; }));
    also(T, 'SetTableBorderLeft', edge(['Left'], function (s, i, k) { return !k; })); also(T, 'SetTableBorderRight', edge(['Right'], function (s, i, k, n, m) { return k === m - 1; }));
    also(T, 'SetTableBorderInsideH', edge(['Top', 'Bottom'], function (s, i, k, n) { return s === 'Top' ? i > 0 : i < n - 1; })); also(T, 'SetTableBorderInsideV', edge(['Left', 'Right'], function (s, i, k, n, m) { return s === 'Left' ? k > 0 : k < m - 1; }));
    also(T, 'SetTableBorderAll', edge(['Top', 'Bottom', 'Left', 'Right']));
  } catch (e) {}
  try { if (Api.GetSheets) {
    /* Das zuletzt geholte Blatt gilt, wenn ein Bereich keines nennt; AddSheet liefert im Editor von sich aus nichts zurück */
    wrap(Api, 'GetSheet', function (o, self, a) { var s = o.apply(self, a); if (s) Api.__bhSheet = s; return s; });
    wrap(Api, 'AddSheet', function (o, self, a) { var s = Api.GetSheet(a[0]); if (!s) { o.apply(self, a); s = Api.GetSheet(a[0]) || Api.GetActiveSheet(); } Api.__bhSheet = s; return s; });
    var W = Object.getPrototypeOf(Api.GetActiveSheet());
    wrap(W, 'AddChart', function (o, self, a) { if (typeof a[1] !== 'boolean') throw new Error('Diagramme legt bh.chart an: bh.chart("Blatt!A1:B5", "column", "Titel", Spalte, Zeile).'); var c = o.apply(self, a), P = c && Object.getPrototypeOf(c); if (P && !P.Delete) P.Delete = function () { this.Chart.deleteDrawingBase(); }; return c; });
    wrap(W, 'GetAllCharts', function (o, self, a) { var l = o.apply(self, a), P = l[0] && Object.getPrototypeOf(l[0]); if (P && !P.Delete) P.Delete = function () { this.Chart.deleteDrawingBase(); }; return l; });
  } } catch (e) {}
  ${STRICT}
})();`;

/** Für alle Arten: Methoden nachschlagen, Optionen prüfen, Bild aus dem Ordner */
const COMMON = `_opts: function (f, ok, what) { if (!f || typeof f !== 'object') throw new Error(what + ' braucht Optionen wie {' + ok[0] + ': …}.'); var near = { size: 'pt', fontsize: 'pt', fontcolor: 'color', textcolor: 'color', background: 'fill', bg: 'fill', backgroundcolor: 'fill', fillcolor: 'fill', colors: 'fill', palette: 'fill', fontfamily: 'font', fontname: 'font', alignment: 'align', textalign: 'align', center: 'align', spacing: 'gap', spaceafter: 'gap', heading: 'style', numberformat: 'number', numformat: 'number', format: 'number', verticalalign: 'valign', border: 'line', width: 'w', height: 'h', legendpos: 'legend', datalabels: 'labels' }; for (var k in f) if (ok.indexOf(k) < 0) { var n = near[k.toLowerCase()]; throw new Error(what + ' kennt „' + k + '“ nicht' + (ok.indexOf(n) >= 0 ? ', nimm „' + n + '“' : '') + '. Möglich: ' + ok.join(', ') + '.'); } },
    _chartInfo: function (c) { var ch = c && c.Chart; if (!ch || !ch.getAllSeries) return undefined; var pt = function (x) { return x && typeof x === 'object' ? (x.val !== undefined ? x.val : x.v) : x; }; var cats, ss = ch.getAllSeries().map(function (s) { var tx = s.tx && ((s.tx.strRef && s.tx.strRef.strCache && s.tx.strRef.strCache.pts && pt(s.tx.strRef.strCache.pts[0])) || s.tx.val); if (!cats) { var cp = s.cat && s.cat.strRef && s.cat.strRef.strCache && s.cat.strRef.strCache.pts; if (cp) cats = cp.map(pt); } var vals = s.getNumPts ? s.getNumPts().map(pt) : undefined; var fmt = s.dLbls && s.dLbls.numFmt && s.dLbls.numFmt.formatCode; return { name: tx, values: vals, format: fmt }; }); return { type: c.GetChartType ? c.GetChartType() : undefined, categories: cats, series: ss }; },
    _chartFormat: function (o, f) { this._opts(f, ['fill', 'title', 'legend', 'labels', 'number'], 'bh.format (Diagramm)'); if (f.fill) { if (Array.isArray(f.fill)) { var n = o.GetAllSeries ? o.GetAllSeries().length : 0; if (n === 1 && f.fill.length > 1) f.fill.forEach(function (c, i) { o.SetDataPointFill(c, 0, i); }); else f.fill.forEach(function (c, i) { o.SetSeriesFill(c, i); }); } else o.SetSeriesFill(f.fill); } if (f.title !== undefined) o.SetTitle(f.title ? String(f.title) : '', 14); if (f.legend !== undefined) o.SetLegendPos(f.legend === false ? 'none' : f.legend || 'none'); if (f.labels !== undefined) o.SetShowDataLabels(!!f.labels); if (f.number !== undefined) this.numbers(o, f.number); return o; },
    methods: function (o) { var r = []; for (var k in o) if (/^[A-Z]/.test(k) && typeof o[k] === 'function') r.push(k); r.toJSON = function () { return this.join(' '); }; r.toString = r.toJSON; return r; },
    _near: function (name) { var seen = {}, words = function (n) { return n.replace(/([A-Z])/g, ' $1').toLowerCase().trim().split(' ').map(function (w) { return w.replace(/s$/, ''); }); }, want = words(name), add = function (o, from) { for (var k in o) if (/^[A-Z]/.test(k) && typeof o[k] === 'function' && (!seen[k] || !seen[k].from)) seen[k] = { from: from }; }; add(Api, 'Api'); if (typeof AscBuilder !== 'undefined') for (var b in AscBuilder) if (AscBuilder[b] && AscBuilder[b].prototype) add(AscBuilder[b].prototype); [['Api.GetPresentation()', function () { return Api.GetPresentation(); }], ['einer Folie, z. B. Api.GetPresentation().GetSlideByIndex(0)', function () { return Api.GetPresentation().GetSlideByIndex(0); }], ['Api.GetActiveSheet()', function () { return Api.GetActiveSheet(); }], ['einem Bereich, z. B. Api.GetActiveSheet().GetRange("A1")', function () { return Api.GetActiveSheet().GetRange('A1'); }], ['Api.GetDocument()', function () { return Api.GetDocument(); }], ['einem Absatz', function () { return Api.GetDocument().GetElement(0); }]].forEach(function (f) { try { add(f[1](), f[0]); } catch (e) {} }); return Object.keys(seen).map(function (k) { var w = words(k), hit = want.filter(function (x) { return w.indexOf(x) >= 0; }); if (k === name) return seen[k].from ? [99, k + ' (an ' + seen[k].from + ')'] : [0, k]; return [hit.filter(function (x) { return !/^(get|set|add|all|by)$/.test(x); }).length * 3 + hit.length - w.length * 0.5, k]; }).filter(function (x) { return x[0] >= 2; }).sort(function (a, b) { return b[0] - a[0]; }).slice(0, 6).map(function (x) { return x[1]; }); },
    _type: function (t) { var all = { column: 'bar', bar: 'horizontalBar', line: 'lineNormal', area: 'area', pie: 'pie', doughnut: 'doughnut', scatter: 'scatter' }; if (t && !all[t]) throw new Error('Diagrammtyp „' + t + '“ gibt es nicht. Möglich: ' + Object.keys(all).join(', ') + '.'); return all[t || 'column']; },
    numbers: function (chart, f) { if (!chart || !chart.SetAxieNumFormat || !f) throw new Error('bh.numbers braucht ein Diagramm und ein Format wie "#,##0.00 €".'); var n = chart.GetAllSeries ? chart.GetAllSeries().length : 1; if (chart.SetSeriaNumFormat) for (var i = 0; i < n; i++) chart.SetSeriaNumFormat(f, i); else if (chart.Chart && chart.Chart.getAllSeries) { var ct = chart.GetChartType ? String(chart.GetChartType()) : '', round = !ct || /^(pie|doughnut|ofpie)/i.test(ct); chart.Chart.getAllSeries().forEach(function (s) { var l = s.dLbls; if (!l) return; [l].concat(l.dLbl || []).forEach(function (x) { if (x && x.numFmt) { if (x.numFmt.setFormatCode) x.numFmt.setFormatCode(f); else x.numFmt.formatCode = f; if (x.numFmt.setSourceLinked) x.numFmt.setSourceLinked(false); else x.numFmt.sourceLinked = false; if (x.setShowVal && (x.showPercent || x.showVal)) { var part = round && /%/.test(f) && x.showPercent; if (x.setShowPercent) x.setShowPercent(!!part); x.setShowVal(!part); } } }); }); if (chart.Chart.handleUpdateInternalChart) chart.Chart.handleUpdateInternalChart(); } ['left', 'right', 'bottom', 'top'].forEach(function (a) { try { chart.SetAxieNumFormat(f, a); } catch (e) {} }); return chart; },
    _img: function (path, w, h) { var i = __images[path]; if (!i) throw new Error('Bild „' + path + '“ fehlt. Gib den Pfad auch im Feld images an.'); if ((w && !isFinite(w)) || (h && !isFinite(h))) throw new Error('Bildmaße sind Zahlen in cm.'); if (!w && !h) w = 12; return [i.url, Math.round((w || h * i.width / i.height) * 360000), Math.round((h || w * i.height / i.width) * 360000)]; },`;

/** Word und PowerPoint: Text und Form in einem Aufruf gestalten */
const FORMAT = `_cells: function (t) { var o = [], w; for (var r = 0; (w = t.GetRow(r)) && w.GetCellsCount && (!t.GetRowsCount || r < t.GetRowsCount()); r++) for (var k = 0; k < w.GetCellsCount(); k++) o.push(w.GetCell(k)); return o; },
    format: function (o, f) {
      var self = this;
      if (typeof o === 'number' && !Api.GetPresentation) { var at = o; o = Api.GetDocument().GetElement(at); if (!o) throw new Error('An Position ' + at + ' steht nichts. bh.outline() zeigt die Positionen.'); }
      var t = o && o.GetClassType ? o.GetClassType() : '';
      if (Array.isArray(o)) { o.forEach(function (x) { self.format(x, f); }); return o; }
      if (!t) throw new Error('bh.format braucht einen Absatz, eine Form, eine Tabelle, ein Diagramm oder eine Liste davon.');
      if (t === 'chart') return this._chartFormat(o, f);
      this._opts(f, ['pt', 'color', 'bold', 'italic', 'underline', 'font', 'align', 'gap', 'style', 'bullet', 'fill', 'line', 'lineWidth', 'valign'], 'bh.format');
      if (f.pt !== undefined && !(+f.pt > 0)) throw new Error('pt ist eine Zahl wie 14, nicht „' + f.pt + '“.');
      if (!Api.GetPresentation && !Api.GetSheets && f.pt !== undefined && +f.pt < 9) throw new Error('Schrift unter 9 pt ist in Word kaum lesbar (gewünscht: ' + f.pt + ' pt). Kürze lieber Text oder verringere Abstände mit {gap: 2}.');
      if (/^table/.test(t)) {
        var slides = !!Api.GetPresentation, cells = t === 'tableCell' ? [o] : [], rest = {}, wide = f.lineWidth || 1, none = f.line === 'keine';
        if (t === 'table') cells = this._cells(o); else if (t === 'tableRow') for (var n = 0; n < o.GetCellsCount(); n++) cells.push(o.GetCell(n));
        for (var k in f) if (!/^(fill|line|lineWidth|valign)$/.test(k)) rest[k] = f[k];
        if (f.line && !slides) { if (t !== 'table') throw new Error('Rahmen setzt dieser Editor in Word nur für die ganze Tabelle: bh.format(tabelle, {line: "#1F3864", lineWidth: 1}). Einzelne Zellen heben sich mit fill ab.'); ['Top', 'Bottom', 'Left', 'Right', 'InsideH', 'InsideV'].forEach(function (s) { o['SetTableBorder' + s](none ? 'none' : 'single', none ? 0 : wide * 8, 0, f.line === 'keine' ? '#000000' : f.line); }); }
        cells.forEach(function (c) {
          if (f.fill) { if (f.fill === 'keine') c.SetShd('nil'); else c.SetShd('clear', f.fill); }
          if (f.valign) c.SetVerticalAlign(f.valign);
          if (f.line && slides) ['Top', 'Bottom', 'Left', 'Right'].forEach(function (s) { c['SetCellBorder' + s](none ? 0 : wide * 0.3528 /* Folien: mm */, none ? Api.CreateNoFill() : f.line); });
          self.format(c.GetContent().GetAllParagraphs(), rest);
        });
        return o;
      }
      if (t === 'documentContent') { self.format(o.GetAllParagraphs(), f); return o; }
      if (o.GetDocContent) { if (f.valign) o.SetVerticalTextAlign(f.valign); if (f.fill) o.SetFill(f.fill === 'keine' ? Api.CreateNoFill() : f.fill); if (f.line) o.SetLine(f.line === 'keine' ? Api.CreateStroke(0, Api.CreateNoFill()) : Api.CreateStroke((f.lineWidth || 1) * 12700, f.line)); var c = o.GetDocContent(), text = {}; for (var k in f) if (!/^(fill|line|lineWidth|valign)$/.test(k)) text[k] = f[k]; if (c) self.format(c.GetAllParagraphs(), text); return o; }
      if (f.fill || f.line || f.valign) throw new Error('fill, line und valign gelten für Formen, Tabellen, Zeilen und Zellen. Absatzhintergrund: absatz.SetShd("clear", "#RRGGBB").');
      if (f.pt) o.SetFontSize(f.pt * 2);
      if (f.color) o.SetColor(f.color);
      if (f.bold !== undefined) o.SetBold(f.bold);
      if (f.italic !== undefined) o.SetItalic(f.italic);
      if (f.underline !== undefined) o.SetUnderline(f.underline);
      if (f.font) o.SetFontFamily(f.font);
      if (f.align && o.SetJc) o.SetJc(f.align === 'block' ? 'both' : f.align);
      if (f.gap !== undefined && o.SetSpacingAfter) { o.SetSpacingBefore(0); o.SetSpacingAfter(f.gap > 0 ? Math.max(20, Math.round(f.gap * 20)) : 0); }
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
    paragraph: function (text, style, at) { var d = Api.GetDocument(), p = Api.CreateParagraph(); p.AddText(text); if (style) { p.SetStyle(style); } if (at === undefined) d.Push(p); else d.AddElement(at, p); return p; },
    table: function (rows, at) { var d = Api.GetDocument(), t = Api.CreateTable(rows[0].length, rows.length); t.SetWidth('percent', 100); try { var s = d.GetStyle('Table Grid'); if (s) t.SetStyle(s); } catch (e) {} rows.forEach(function (r, i) { r.forEach(function (v, j) { var p = t.GetCell(i, j).GetContent().GetElement(0); p.AddText(String(v)); if (!i) p.SetBold(true); }); }); if (at === undefined) d.Push(t); else d.AddElement(at, t); return t; },
    image: function (path, w, at) { var d = Api.GetDocument(), i = this._img(path, w || 16), p = Api.CreateParagraph(); p.AddDrawing(Api.CreateImage(i[0], i[1], i[2])); if (at === undefined) d.Push(p); else d.AddElement(at, p); return p; }
  }`,
  xlsx: `{
    ${COMMON}
    _range: function (a) { var m = a.lastIndexOf('!'), all = Api.GetSheets(), names = all.map(function (s) { return s.GetName(); }); if (m < 0 && all.length > 1 && Api.__bhSheet) return Api.__bhSheet.GetRange(a); if (m < 0) { if (all.length > 1) throw new Error('Die Mappe hat mehrere Blätter. Schreib das Blatt dazu, z. B. "' + names[0] + '!' + a + '". Vorhanden: ' + names.join(', ')); return Api.GetActiveSheet().GetRange(a); } var n = a.slice(0, m).replace(/^'|'$/g, '').replace(/''/g, "'"), i = names.indexOf(n); if (i < 0) throw new Error('Das Blatt „' + n + '“ gibt es nicht. Vorhanden: ' + names.join(', ')); return all[i].GetRange(a.slice(m + 1)); },
    format: function (r, f) { if (typeof r === 'string') r = this._range(r); if (r && r.GetClassType && r.GetClassType() === 'chart') return this._chartFormat(r, f); this._opts(f, ['fill', 'color', 'bold', 'italic', 'underline', 'pt', 'font', 'align', 'valign', 'number', 'wrap'], 'bh.format'); if (f.fill) r.SetFillColor(f.fill === 'keine' ? 'No Fill' : f.fill); if (f.color) r.SetFontColor(f.color); if (f.bold !== undefined) r.SetBold(f.bold); if (f.italic !== undefined) r.SetItalic(f.italic); if (f.underline !== undefined) r.SetUnderline(f.underline ? 'single' : 'none'); if (f.wrap !== undefined) r.SetWrap(f.wrap); if (f.valign) r.SetAlignVertical(f.valign); if (f.pt) r.SetFontSize(f.pt); if (f.font) r.SetFontName(f.font); if (f.align) r.SetAlignHorizontal(f.align); if (f.number) r.SetNumberFormat(f.number); return r; },
    where: function (a, test, f) { var self = this, r = this._range(a), v = r.GetValue2 ? r.GetValue2() : r.GetValue(), n = 0, m = /^(.*!)?\\$?([A-Z]+)\\$?(\\d+):\\$?([A-Z]+)/.exec(a); if (!m || !Array.isArray(v)) throw new Error('bh.where braucht einen Bereich mit mehreren Zeilen wie "A2:F9".'); v.forEach(function (row, i) { if (!test(row.map(function (x) { return x !== '' && x !== null && !isNaN(x) ? +x : x; }), i)) return; n++; self.format((m[1] || '') + m[2] + (+m[3] + i) + ':' + m[4] + (+m[3] + i), f); }); return n + ' Zeilen'; },
    outline: function () { return Api.GetSheets().map(function (s) { var u = s.GetUsedRange(), c = (s.GetAllCharts ? s.GetAllCharts() : []).map(function (c, i) { var x = c.Chart, t = '', r = []; try { t = x.chart.title.tx.rich.content.GetText().trim(); } catch (e) {} try { r = x.getAllSeries().map(function (y) { return y.val.numRef.f; }); } catch (e) {} return '\\n  Diagramm ' + i + (t ? ' „' + t + '“' : '') + (r.length ? ': ' + r.join(', ') : ''); }); return 'Blatt „' + s.GetName() + '“, ' + u.GetAddress(false, false) + c.join(''); }).join('\\n'); },
    image: function (path, col, row, w, h) { var i = this._img(path, w, h); Api.GetActiveSheet().AddImage(i[0], i[1], i[2], col || 0, 0, row || 0, 0); },
    font: function (name) { Api.GetSheets().forEach(function (s) { s.GetUsedRange().SetFontName(name); }); },
    chart: function (range, type, title, col, row, w, h) { if (typeof col === 'string' && /^[A-Z]$/i.test(col)) col = col.toUpperCase().charCodeAt(0) - 65; if ([col, row, w, h].some(function (v) { return v !== undefined && !(typeof v === 'number' && isFinite(v)); })) throw new Error('bh.chart(bereich, typ, titel, spalte, zeile, breite, höhe): Spalte und Zeile als Nummer ab 0, Maße in cm.'); var s = this._range(range).GetWorksheet(), m = range.lastIndexOf('!'); range = "'" + s.GetName().replace(/'/g, "''") + "'!" + range.slice(m + 1).replace(/\\$/g, '').replace(/([A-Z]+)([0-9]+)/g, '$$$1$$$2'); var c = s.AddChart(range, false, this._type(type), 2, (w || 14) * 360000, (h || 8) * 360000, col === undefined ? 5 : col, 0, row === undefined ? 1 : row, 0); if (!c) throw new Error('Diagramm nicht möglich, Bereich prüfen'); if (title) c.SetTitle(title, 13); return c; }
  }`,
  pptx: `{
    ${COMMON}
    ${FORMAT}
    slide: function (n) { if (n && n.GetClassType) return n; var p = Api.GetPresentation(), s = typeof n === 'number' && n > 0 ? p.GetSlideByIndex(n - 1) : null; if (!s) throw new Error('Folie ' + n + ' gibt es nicht (vorhanden: 1 bis ' + p.GetSlidesCount() + ').'); return s; },
    shape: function (slide, k) { if (k === undefined) throw new Error('bh.shape(folie, form): Welche Form? Nummer ab 0 oder Text daraus, bh.outline() zeigt alle.'); var l = this.slide(slide).GetAllDrawings(), s = typeof k === 'number' ? l[k] : l.filter(function (d) { var c = d.GetDocContent && d.GetDocContent(); return d.GetName() === k || (c && c.GetText().indexOf(k) >= 0); })[0]; if (!s) throw new Error('Form „' + k + '“ gibt es auf dieser Folie nicht. bh.outline() zeigt alle.'); return s; },
    outline: function () { var self = this, p = Api.GetPresentation(), o = [], cm = function (v) { return Math.round(v / 36000) / 10; }; for (var i = 0; i < p.GetSlidesCount(); i++) p.GetSlideByIndex(i).GetAllDrawings().forEach(function (s, k) { var c = s.GetDocContent && s.GetDocContent(), t = s.GetClassType(); o.push({ slide: i + 1, shape: k, type: t, x: cm(s.GetPosX()), y: cm(s.GetPosY()), w: cm(s.GetWidth()), h: cm(s.GetHeight()), text: c ? c.GetText().trim() : undefined, chart: t === 'chart' ? self._chartInfo(s) : undefined }); }); return { width: cm(p.GetWidth()), height: cm(p.GetHeight()), shapes: o }; },
    background: function (n, color) { var p = Api.GetPresentation(); if (n === 'alle' || n === 'all') for (var i = 0; i < p.GetSlidesCount(); i++) p.GetSlideByIndex(i).SetBackground(color); else this.slide(n).SetBackground(color); },
    notes: function (n, text) { var s = this.slide(n), g = s.GetNotesPage && s.GetNotesPage(), b = g && g.GetBodyShape && g.GetBodyShape(); if (b) this.text(b, String(text).split('\\n')); else s.AddNotesText(String(text)); },
    font: function (name) { var self = this, p = Api.GetPresentation(); for (var i = 0; i < p.GetSlidesCount(); i++) { p.GetSlideByIndex(i).GetAllShapes().forEach(function (s) { var c = s.GetDocContent(); if (c) c.GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); p.GetSlideByIndex(i).GetAllTables().forEach(function (t) { self._cells(t).forEach(function (c) { c.GetContent().GetAllParagraphs().forEach(function (q) { q.SetFontFamily(name); }); }); }); } },
    text: function (shape, lines) { var c = shape.GetDocContent(), f = c.GetElement(0); lines = [].concat(lines); while (c.GetElementsCount() > lines.length) c.RemoveElement(c.GetElementsCount() - 1); lines.forEach(function (t, i) { var q = i < c.GetElementsCount() ? c.GetElement(i) : null; if (!q) { q = f.Copy(); c.Push(q); } var r = null; for (var k = q.GetElementsCount() - 1; k >= 0; k--) { var e = q.GetElement(k); if (e.GetClassType() === 'run') { if (r) r.Delete(); r = e; } } if (r) { r.ClearContent(); r.AddText(t); } else q.AddText(t); }); },
    addSlide: function (like, title, bullets) { var p = Api.GetPresentation(), n = this.slide(like || 1).Duplicate(), self = this; n.MoveTo(p.GetSlidesCount() - 1); n = p.GetSlideByIndex(p.GetSlidesCount() - 1); var sh = n.GetAllShapes().filter(function (s) { return s.GetDocContent(); }).sort(function (a, b) { return a.GetPosY() - b.GetPosY(); }); n.GetAllDrawings().forEach(function (d) { if (d.GetClassType() !== 'shape') d.Delete(); }); if (sh[0]) self.text(sh[0], title); sh.slice(1).forEach(function (s, i) { if (i === 0 && bullets && bullets.length) self.text(s, bullets); else s.Delete(); }); if (n.GetNotesPage) self.notes(n, ''); return n; },
    ink: function (fill) { var v = parseInt(String(fill).replace('#', ''), 16); return ((v >> 16 & 255) * 0.3 + (v >> 8 & 255) * 0.59 + (v & 255) * 0.11) > 150 ? '#1B1F27' : '#FFFFFF'; },
    _below: function (slide, tall) { var end = 0; slide.GetAllDrawings().forEach(function (d) { var b = (d.GetPosY() + d.GetHeight()) / 360000, c = d.GetDocContent && d.GetDocContent(); if (b < tall * 0.97 && d.GetPosY() / 360000 < tall * 0.88 && (!c || c.GetText().trim() || !d.GetPlaceholder || !d.GetPlaceholder())) end = Math.max(end, b); }); return end; },
    _clear: function (slide, f, tall) { var end = 0, rows = [].concat(f.text).join('\\n').split('\\n'), tw = Math.min(f.w, Math.max.apply(null, rows.map(function (l) { return l.length; })) * (f.pt || 18) * 0.0353 * 0.55 + 0.5), tx = f.align === 'right' ? f.x + f.w - tw : f.align === 'center' ? f.x + (f.w - tw) / 2 : f.x; slide.GetAllDrawings().forEach(function (d) { if (!d.GetFill || (d.GetPlaceholder && d.GetPlaceholder())) return; try { if (/nofill/i.test(JSON.stringify(d.GetFill().ToJSON ? d.GetFill().ToJSON() : ''))) return; } catch (e) {} var x = d.GetPosX() / 360000, y = d.GetPosY() / 360000, b = y + d.GetHeight() / 360000, r = x + d.GetWidth() / 360000; var cross = tx < r - 0.1 && tx + tw > x + 0.1 && f.y < b - 0.05 && f.y + f.h > y + 0.05, inside = tx >= x - 0.1 && tx + tw <= r + 0.1 && f.y >= y - 0.05 && f.y + f.h <= b + 0.05; if (cross && !inside && f.y > y && b - y < tall * 0.9) end = Math.max(end, b); }); if (!end) return f.y; /* Der Kasten braucht nur so viel Höhe wie sein Text */ var need = [].concat(f.text).join('\\n').split('\\n').length * (f.pt || 18) * 0.0353 * 1.25 + 0.25; f.h = Math.min(f.h, Math.max(need, 0.6)); if (end + 0.1 + f.h > tall - 0.1) throw new Error('Der Text läge halb auf einer Fläche, die bis y = ' + end.toFixed(1) + ' cm reicht; darunter sind nur ' + (tall - end).toFixed(1) + ' cm frei. Schreib ihn in eine Zeile, nimm weniger pt oder einen anderen Platz.'); return Math.min(end + 0.2, tall - 0.1 - f.h); },
    /* Reicht das Textfeld der Folie bis unter den neuen Kasten, rückt es zusammen; die Schrift wird nur kleiner, wenn es sonst nicht passt */
    _room: function (slide, f) { slide.GetAllDrawings().forEach(function (d) { var c = d.GetDocContent && d.GetDocContent(); if (!c || !d.GetPlaceholder || !d.GetPlaceholder() || !c.GetText().trim()) return; var x = d.GetPosX() / 360000, y = d.GetPosY() / 360000, w = d.GetWidth() / 360000, h = d.GetHeight() / 360000, next = f.y - 0.3 - y; if (h < 4 || f.x >= x + w || f.x + f.w <= x || f.y >= y + h || next < h * 0.55) return; var ps = c.GetAllParagraphs(), size = 0; ps.forEach(function (q) { for (var i = 0; i < q.GetElementsCount(); i++) { var r = q.GetElement(i), tp = r.GetTextPr && r.GetTextPr(), z = tp && tp.GetFontSize && tp.GetFontSize(); if (z) size = Math.max(size, z / 2); } }); if (!size) return; var need = function (pt) { return ps.reduce(function (sum, q) { return sum + (Math.ceil(q.GetText().trim().length * pt * 0.0353 * 0.6 / (w - 1.8)) || 1) * pt * 0.0353 * 1.2 + pt * 0.0353 * 0.35; }, 0.3); }, pt = size; while (pt > 14 && need(pt) > next) pt -= 1; if (need(pt) > next) return; d.SetSize(w * 360000, next * 360000); if (pt < size) ps.forEach(function (q) { q.SetFontSize(Math.round(pt * 2)); }); }); },
    box: function (n, f) { this._opts(f, ['x', 'y', 'w', 'h', 'text', 'fill', 'color', 'pt', 'bold', 'font', 'align', 'valign', 'line', 'lineWidth', 'round', 'form'], 'bh.box'); ['x', 'y', 'w', 'h', 'pt'].forEach(function (k) { if (f[k] !== undefined && !isFinite(f[k])) throw new Error('bh.box: ' + k + ' ist eine Zahl (cm bzw. pt), nicht „' + f[k] + '“.'); else if (f[k] !== undefined) f[k] = +f[k]; }); if (f.text) f.text = [].concat(f.text).join('\\n').split('\\n'); var slide = this.slide(n), page = Api.GetPresentation(), wide = page.GetWidth() / 360000, tall = page.GetHeight() / 360000; if (f.x === undefined) { f.x = wide * 0.06; if (f.y === undefined) slide.GetAllDrawings().forEach(function (d) { var c = d.GetDocContent && d.GetDocContent(); if (c && d.GetPlaceholder && d.GetPlaceholder() && c.GetText().trim() && d.GetHeight() / 360000 > 4) f.x = Math.min(d.GetPosX() / 360000, wide * 0.3); }); if (!f.w) f.w = wide * 0.94 - f.x; } if (!f.w) f.w = wide - f.x - wide * 0.06; if (!f.h) f.h = Math.max(1, [].concat(f.text || '').length * (f.pt || 18) * 0.05); if (f.x + f.w > wide - 0.5) { f.w = Math.min(f.w, wide * 0.88); f.x = Math.max(0.5, Math.min(f.x, wide - 0.5 - f.w)); } if (f.y === undefined) { f.y = this._below(slide, tall) + 0.3; if (f.y + f.h > tall * 0.92 && f.text) { var low = f.y; f.y = tall * 0.92 - f.h; this._room(slide, f); f.y = Math.max(f.y, Math.min(low, this._below(slide, tall) + 0.2)); } if (f.y + f.h > tall - 0.3) throw new Error('Unter dem Inhalt ist kein Platz für ' + f.h.toFixed(1) + ' cm (frei ab y = ' + f.y.toFixed(1) + ', Folie ' + tall.toFixed(1) + ' cm hoch). Nimm weniger pt oder h, oder bau die Folie mit SlidesEdit neu auf.'); } else { if (!f.fill && f.text) f.y = this._clear(slide, f, tall); if (f.text) this._room(slide, f); } var none = Api.CreateNoFill(), s = Api.CreateShape(f.form || (f.round ? 'roundRect' : 'rect'), f.w * 360000, f.h * 360000, f.fill ? Api.CreateSolidFill(f.fill) : none, f.line ? Api.CreateStroke((f.lineWidth || 1) * 12700, f.line) : Api.CreateStroke(0, none)); s.SetPosition(f.x * 360000, f.y * 360000); if (f.text) { var color = f.color || (f.fill && this.ink(f.fill)), c = s.GetDocContent(); [].concat(f.text).forEach(function (t, i) { var q = i ? Api.CreateParagraph() : c.GetElement(0), r = Api.CreateRun(); r.AddText(String(t)); if (!color) r.SetFill(Api.CreateSolidFill(Api.CreateSchemeColor('tx1'))); q.AddElement(r); if (i) c.Push(q); }); this.format(c.GetAllParagraphs(), { pt: f.pt || 18, color: color, bold: !!f.bold, font: f.font, align: f.align || (f.fill ? 'center' : 'left') }); s.SetVerticalTextAlign(f.valign || (f.fill ? 'center' : 'top')); } slide.AddObject(s); return s; },
    table: function (n, rows, x, y, w, h) { if (!Array.isArray(rows) || !Array.isArray(rows[0]) || [x, y, w].some(function (v) { return !isFinite(v); })) throw new Error('bh.table(folie, [["A","B"],["1","2"]], x, y, breite): Maße in cm.'); var slide = this.slide(n), self = this, t = Api.CreateTable(rows[0].length, rows.length); t.SetPosition(x * 360000, y * 360000); t.SetSize(w * 360000, (h || rows.length * 1.1) * 360000); rows.forEach(function (r, i) { var row = t.GetRow(i); row.SetHeight((h ? h / rows.length : 1.1) * 360000); r.forEach(function (v, k) { var p = row.GetCell(k).GetContent().GetElement(0); p.AddText(String(v)); if (!i) p.SetBold(true); p.SetFontSize(28); }); }); slide.AddObject(t); return t; },
    textbox: function (slide, text, x, y, w, h, pt, color) { return this.box(slide, { text: text, x: x, y: y, w: w, h: h, pt: pt, color: color }); },
    image: function (n, path, x, y, w, h) { var i = this._img(path, w, h), d = Api.CreateImage(i[0], i[1], i[2]); d.SetPosition((x || 0) * 360000, (y || 0) * 360000); this.slide(n).AddObject(d); return d; },
    chart: function (slide, type, categories, series, x, y, w, h, title) { if (Array.isArray(series) && series.every(function (s) { return s && s.name !== undefined && Array.isArray(s.values); })) { var byName = {}; series.forEach(function (s) { byName[s.name] = s.values; }); series = byName; } if (!series || typeof series !== 'object' || !Object.keys(series).every(function (k) { return Array.isArray(series[k]); }) || [x, y, w, h].some(function (v) { return !isFinite(v); })) throw new Error('bh.chart(folie, typ, ["Q1","Q2"], {"Umsatz": [1, 2]}, x, y, breite, höhe): Maße in cm.'); var names = Object.keys(series), c = Api.CreateChart(this._type(type), names.map(function (k) { return series[k]; }), names, categories, w * 360000, h * 360000, 24); c.SetPosition(x * 360000, y * 360000); if (title) c.SetTitle(title, 14); var none = Api.CreateNoFill(); if (c.SetFill) c.SetFill(none); if (c.SetOutLine) c.SetOutLine(Api.CreateStroke(0, none)); if (c.SetMajorHorizontalGridlines) c.SetMajorHorizontalGridlines(Api.CreateStroke(6350, '#8A93A3')); this.slide(slide).AddObject(c); return c; }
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
  return `(function(${HIDDEN.join(',')}){${cell ? 'var __l=Api.GetLocale();Api.SetLocale(1033);' : ''}try{${helpers ? `${COLORS}var __images=${JSON.stringify(images)},bh=${HELPERS[kind]};${kind === 'pptx' ? 'Api.GetDocument=function(){return Api.GetPresentation()};' : ''}` : ''}var __r=(function(){\n${code}\n})();if(__r&&__r.GetClassType)__r=null;try{return JSON.stringify({ok:__r===undefined?null:__r},function(k,v){return v&&typeof v==='object'&&v.GetClassType?'<'+v.GetClassType()+'>':v})}catch(__x){return JSON.stringify({ok:'(Das Skript lief durch, nur die Rückgabe ist nicht darstellbar: Sie enthält innere Objekte des Editors. Gib Texte und Zahlen zurück.)'})}}catch(e){var __e=String(e&&e.message||e),__n=[];${helpers ? "try{var __m=/(\\w+) is not a function/.exec(__e);if(__m)__n=bh._near(__m[1])}catch(x){}" : ''}return JSON.stringify({error:__e,near:__n.length?__n:undefined})}${cell ? 'finally{Api.SetLocale(__l)}' : ''}})()`;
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
Nimm zuerst die Helfer bh.… (Maße in cm, Schrift in pt). Direkt in der API gelten EMU (1 cm = 360000; SetPosition und SetSize auf Folien nehmen auch cm), in Word und PowerPoint halbe Punkt (SetFontSize(24) = 12 pt) und Nummern ab 0 (nur Api.GetSlide(1) ist wie bei bh die erste Folie). return bh.methods(objekt) nennt alle Methoden eines Objekts; rate keine Namen.
bh.format(ziel, {pt, color, bold, italic, font, align, gap, style, bullet}) gestaltet Text (gap: Abstand nach dem Absatz in pt; style: Name einer Word-Formatvorlage; bullet: true macht einen Aufzählungspunkt daraus, false wieder einen gewöhnlichen Absatz); ziel in Word: Position aus bh.outline(), Absatz, Fundstelle, Tabelle, Zeile, Zelle oder eine Liste davon, in PowerPoint: Form, Tabelle, Zeile oder Zelle (Tabellen und Formen auch fill, line, lineWidth), in Excel: Bereich "A1:C1", bei mehreren Blättern "Blatt!A1:C1" (auch fill, number). Vorhandene Diagramme in einem Zug: bh.format(diagramm, {fill, title, legend, labels, number}) (fill als "#RRGGBB" oder Liste je Reihe/Segment, legend: "bottom"|"right"|"none", labels: true|false, number: '#,##0 "€"'); Formate immer englisch schreiben, angezeigt wird 1.240,50 €. Eigene Bilder (z. B. von DrawImage) gehören mit Pfad ins Feld images und kommen mit bh.image hinein.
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
  return bh.outline() // alle Formen mit Text, Lage, Größe und Diagrammdaten (Kategorien, Reihen, Werte, Format)
  bh.format(bh.shape(2, 0), {pt: 32, color: "#FFFFFF", fill: "#123456"}); // Form 0 auf Folie 2; statt der Nummer geht auch ein Stück Text der Form
  bh.background(2, "#0B1220"); /* oder "alle" */ bh.text(bh.shape(2, 1), ["Zeile 1", "Zeile 2"]); /* Text ersetzen, Gestaltung bleibt */ bh.notes(2, "Notiz");
  bh.box(2, {x: 2, y: 5, w: 8, h: 3, fill: "#E30613", color: "#FFFFFF", text: "Kasten", pt: 18, round: true}); // ohne fill: freier Text; ohne x und y sucht sich der Kasten Platz unter dem Inhalt
  bh.image(2, "bilder/schloss.png", 20, 4, 10); /* x, y, Breite */ bh.chart(2, "column", ["Q1","Q2"], {"Umsatz": [120, 140]}, 2, 4.5, 21, 12); /* x, y, Breite, Höhe */ bh.table(2, [["Artikel","Preis"],["Schraube","0,45 €"]], 2, 5, 20); bh.font("Montserrat");
  var c = bh.slide(2).GetAllCharts()[0]; bh.format(c, {fill: ["#1E5631", "#ED7D31"], title: "Umsatz", legend: "bottom", labels: true, number: '#,##0 "€"'}); /* einzelner Punkt: c.SetDataPointFill("#ED7D31", 0, 3) */
  var f = bh.slide(1); f.Duplicate(); f.Delete(); var s = bh.shape(1, 0); s.SetPosition(x, y); s.SetSize(b, h); s.Delete(); // auch hier cm`,
  parameters: {
    type: 'object',
    properties: {
      path: { type: 'string', description: 'Die .docx-, .xlsx- oder .pptx-Datei; sie wird bei Bedarf geöffnet' },
      code: { type: 'string', description: 'JavaScript mit der Document-Builder-API' },
      images: { type: 'array', items: { type: 'string' }, description: 'Pfade der Bilder, die das Skript mit bh.image einfügt' },
      description: { type: 'string', description: 'Was sich ändert, in wenigen Worten auf Deutsch (erscheint in der Rückfrage an den Nutzer)' },
    },
    required: ['path', 'code', 'description'],
  },
  isEnabled: ({ services, isSubagent }) => !!services.liveOffice && !isSubagent,
  paths: (i) => [i.path, ...(i.images ?? [])],
  title: (i) => i.description?.trim() || summarizeScript(i.code, i.path),
  async validate(i, ctx) {
    const p = normalizePath(i.path);
    if (!liveKind(p)) return 'OfficeScript arbeitet nur mit .docx-, .xlsx- und .pptx-Dateien.';
    if (!i.description?.trim()) return 'description fehlt: Beschreibe in wenigen Worten auf Deutsch, was das Skript ändert.';
    if (!(await ctx.fs.stat(p))) return `${p} gibt es nicht. Neue Dokumente erstellt CreateDocument.`;
    if (!ctx.workspace.wasRead(p)) return `Lies ${p} zuerst mit Read, bevor du die Datei änderst.`;
    return ctx.workspace.staleReason(p);
  },
  preview: async (i) => ({ type: 'code', language: 'javascript', code: i.code, description: i.description?.trim() || summarizeScript(i.code, i.path) }),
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
      if (changed && kind !== 'xlsx') out.push(...(await editCheck(ctx, before, after)));
    }
    return { content: out.join('\n'), images: look, isError: !!error || undefined, ...(r.bytes || r.unsaved ? {} : { unchanged: true }), ...(changed ? { display: { type: 'diff' as const, path: p, before, after } } : {}) };
  },
};

/** Kurze deutsche Zusammenfassung, falls das Modell keine Beschreibung liefert */
export function summarizeScript(code: string, path: string): string {
  const parts: string[] = [];
  if (/\bbh\.outline\s*\(/.test(code) && !/\b(bh\.(format|row|cell|table|paragraph|box|chart|image|background|text|notes|font|numbers)|Set[A-Z]|Add[A-Z]|Remove|Delete)\b/.test(code)) return `Aufbau von ${basename(path)} auslesen`;
  if (/\b(bh\.chart|GetAllCharts|SetSeriesFill|SetDataPointFill|SetLegendPos|bh\.numbers)\b/.test(code)) parts.push('Diagramm anpassen');
  if (/\b(bh\.(table|row|cell)|CreateTable)\b/.test(code)) parts.push('Tabelle bearbeiten');
  if (/\b(bh\.format|bh\.font|SetFont|SetColor|SetFill|SetBold|SetShd)\b/.test(code)) parts.push('Gestaltung anpassen');
  if (/\b(bh\.(paragraph|text|box|addSlide)|AddText|SearchAndReplace)\b/.test(code)) parts.push('Inhalt bearbeiten');
  if (/\b(bh\.image|CreateImage)\b/.test(code)) parts.push('Bild einfügen');
  if (/\b(bh\.background|SetBackground)\b/.test(code)) parts.push('Hintergrund ändern');
  return parts.length ? parts.slice(0, 2).join(' und ') : `${basename(path)} bearbeiten`;
}

/** Was kleineren Modellen nach den häufigsten Fehlern weiterhilft */
function hint(error: string, near?: string[], table = false): string {
  if (/\.Set(Bold|Italic|Color|FontSize|FontFamily|Jc|Shd|Fill)\w* is not a function/.test(error)) return '. So geht es an Absatz, Form, Tabelle, Zeile und Zelle: bh.format(objekt, {bold: true, color: "#FFFFFF", fill: "#1F3864", align: "center"}).';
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
