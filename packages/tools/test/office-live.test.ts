import { afterEach, describe, expect, it, vi } from 'vitest';
import { Agent, autoHost, MemoryTextCache, type LiveOfficeService, type Tool } from '@bh/agent-core';
import { createDocumentService } from '@bh/documents';
import { MemoryFs } from '@bh/fs';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { createDefaultTools, editScript, liveKind, type LiveKind, OfficeScriptTool, readScriptResult, selectionScript, summarizeScript, wrapScript } from '../src/index.js';

const KINDS: LiveKind[] = ['docx', 'xlsx', 'pptx'];

/** Wertet ein verpacktes Skript so aus wie der Editor: als Ausdruck mit dem globalen Objekt Api */
const evaluate = (script: string, Api: unknown = {}): any => new Function('Api', `return ${script}`)(Api);

/** Excel merkt sich die eingestellte Sprache; alle Wechsel werden festgehalten */
function localeApi(start = 1031) {
  const calls: number[] = [];
  let locale = start;
  return { calls, GetLocale: () => locale, SetLocale: (l: number) => (calls.push(l), (locale = l)) };
}
/** Mappe mit Blättern; AddSheet liefert wie im echten Editor nichts zurück */
function sheetsApi(names: string[], ranges: string[]) {
  const removed: string[] = [];
  class Chart {
    Chart: { deleteDrawingBase: () => void };
    constructor(name: string) { this.Chart = { deleteDrawingBase: () => void removed.push(name) }; }
    SetTitle() {}
  }
  class Range { constructor(private sheet: Sheet) {} GetWorksheet() { return this.sheet; } }
  class Sheet {
    constructor(private name: string) {}
    GetName() { return this.name; }
    GetRange() { return new Range(this); }
    AddChart(r: string) { ranges.push(r); return new Chart(this.name); }
    GetAllCharts() { return [new Chart(this.name)]; }
  }
  const sheets = names.map((n) => new Sheet(n));
  const api = { ...localeApi(), CreateRGBColor: () => ({}), GetSheets: () => sheets, GetActiveSheet: () => sheets.at(-1), GetSheet: (n: string) => sheets.find((s) => s.GetName() === n) ?? null, AddSheet: (n: string) => void sheets.push(new Sheet(n)) };
  return { api, removed };
}
const apiFor = (kind: LiveKind) => (kind === 'xlsx' ? localeApi() : {});

describe('wrapScript', () => {
  it('liefert für alle Arten und mit oder ohne Helfer {ok} bzw. {error}', () => {
    for (const kind of KINDS) {
      for (const helpers of [false, true]) {
        const run = (code: string) => JSON.parse(evaluate(wrapScript(code, kind, { helpers }), apiFor(kind)));
        expect(run('return { a: [1, "x"] };'), kind).toEqual({ ok: { a: [1, 'x'] } });
        expect(run('var x = 1;')).toEqual({ ok: null });
        expect(run('return 0 // Kommentar am Ende')).toEqual({ ok: 0 });
        expect(run('return { GetClassType: function () {} };')).toEqual({ ok: null });
        expect(run('throw new Error("kaputt");')).toEqual({ error: 'kaputt' });
        expect(run('throw "nur Text";')).toEqual({ error: 'nur Text' });
        expect(run('var a = {}; a.a = a; return a;').ok).toContain('nicht darstellbar');
        expect(run('return { p: { GetClassType: function () { return "paragraph"; } } };')).toEqual({ ok: { p: '<paragraph>' } });
        expect(run('return typeof bh;')).toEqual({ ok: helpers ? 'object' : 'undefined' });
      }
    }
  });

  it('stellt in Excel auf Gebietsschema 1033 und auch nach einem Fehler zurück', () => {
    for (const code of ['return Api.GetLocale();', 'throw new Error("x");']) {
      const api = localeApi();
      const out = JSON.parse(evaluate(wrapScript(code, 'xlsx'), api));
      expect(out).toEqual(code.startsWith('return') ? { ok: 1033 } : { error: 'x' });
      expect(api.calls).toEqual([1033, 1031]);
    }
    for (const kind of ['docx', 'pptx'] as const) expect(wrapScript('', kind)).not.toContain('Locale');
  });

  it('verdeckt Fenster, Netz und Speicher vor dem Skript', () => {
    const names = ['window', 'self', 'globalThis', 'top', 'parent', 'document', 'location', 'navigator', 'fetch', 'XMLHttpRequest', 'WebSocket', 'Worker', 'open', 'postMessage', 'localStorage', 'indexedDB', 'setTimeout', 'AscCommon'];
    const code = `return [${names.map((n) => `typeof ${n}`).join(',')}];`;
    for (const kind of KINDS) expect(JSON.parse(evaluate(wrapScript(code, kind, { helpers: true }), apiFor(kind))).ok).toEqual(names.map(() => 'undefined'));
  });

  it('erzeugt gültigen Code ohne „import “ und ohne verschachteltes eval', () => {
    const scripts = KINDS.flatMap((kind) => [
      wrapScript('return 1;', kind, { helpers: true }),
      wrapScript(selectionScript(kind), kind),
      wrapScript(editScript(kind, { replacements: [{ find: 'a', replace: 'b' }], cells: [{ cell: 'A1', value: 1 }] })!, kind),
    ]);
    for (const s of scripts) {
      expect(() => new Function('Api', `return ${s}`)).not.toThrow();
      expect(s).not.toContain('import ');
      expect(s).not.toMatch(/\beval\b|\bFunction\s*\(\s*['"`]/);
    }
  });

  it('gibt den Excel-Helfern absolute Bereiche mit Blattnamen', () => {
    const ranges: string[] = [];
    const { api } = sheetsApi(['Umsatz', 'Anderes Blatt'], ranges);
    for (const range of ['Umsatz!A1:B5', 'Umsatz!$A$1:$B$5', "'Anderes Blatt'!C2:D3"]) expect(JSON.parse(evaluate(wrapScript(`bh.chart(${JSON.stringify(range)})`, 'xlsx', { helpers: true }), api))).toEqual({ ok: null });
    expect(ranges).toEqual(["'Umsatz'!$A$1:$B$5", "'Umsatz'!$A$1:$B$5", "'Anderes Blatt'!$C$2:$D$3"]);
  });

  it('nimmt ohne Blattnamen das zuletzt geholte Blatt; AddSheet liefert es, Diagramme lassen sich entfernen', () => {
    const ranges: string[] = [];
    const { api, removed } = sheetsApi(['Kunden'], ranges);
    const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'xlsx', { helpers: true }), api));
    expect(run('var s = Api.AddSheet("Je Region"); bh.chart("A1:B3"); return s.GetName();')).toEqual({ ok: 'Je Region' });
    expect(run('bh.chart("Je Region!A1:B4"); Api.GetSheet("Kunden"); bh.chart("A1:B2");')).toEqual({ ok: null });
    expect(ranges).toEqual(["'Je Region'!$A$1:$B$3", "'Je Region'!$A$1:$B$4", "'Kunden'!$A$1:$B$2"]);
    // Ein neues Skript fängt ohne gemerktes Blatt an
    expect(run('bh.chart("A1:B2")').error).toContain('mehrere Blätter');
    expect(run('Api.GetSheet("Kunden").AddChart("A1:B2", "bar")').error).toContain('bh.chart');
    run('Api.GetSheet("Kunden").GetAllCharts()[0].Delete();');
    expect(removed).toEqual(['Kunden']);
  });

  // FEHLER in office-live.ts (bh.chart): Ein Apostroph im Blattnamen muss im Bezug verdoppelt werden
  it('maskiert einen Apostroph im Blattnamen', () => {
    const ranges: string[] = [];
    const { api } = sheetsApi(["Anna's"], ranges);
    evaluate(wrapScript('bh.chart("A1:B5")', 'xlsx', { helpers: true }), api);
    expect(ranges).toEqual(["'Anna''s'!$A$1:$B$5"]);
  });

  it('formatiert Excel-Diagrammbeschriftungen auch ohne natives SetSeriaNumFormat und schaltet bei Säulen nicht auf showPercent um', () => {
    const axes: [string, string][] = [];
    let updated = 0;
    const makeLbl = (code = '#,##0.00') => {
      const lbl = {
        showVal: true,
        showPercent: false,
        numFmt: {
          formatCode: code,
          sourceLinked: false,
          setFormatCode(f: string) { this.formatCode = f; },
          setSourceLinked(v: boolean) { this.sourceLinked = v; },
        },
        setShowVal(v: boolean) { lbl.showVal = v; },
        setShowPercent(v: boolean) { lbl.showPercent = v; },
        setShowSerName() {},
        setShowCatName() {},
      };
      return lbl;
    };
    const dLbls = makeLbl();
    class ExcelChart {
      Chart = {
        getAllSeries: () => [{ idx: 0, dLbls, getNumPts: () => [{ val: 0.42 }, { val: 0.87 }] }],
        handleUpdateInternalChart: () => { updated++; },
      };
      GetClassType() { return 'chart'; }
      GetChartType() { return 'bar'; }
      GetAllSeries() { return [{}]; }
      SetShowDataLabels() { return true; }
      SetAxieNumFormat(f: string, ax?: string) { if (ax) axes.push([f, ax]); return true; }
    }
    const chart = new ExcelChart();
    class Sheet {
      GetName() { return 'Kennzahlen'; }
      GetRange() { return { GetWorksheet: () => this }; }
      GetAllCharts() { return [chart]; }
    }
    const sheet = new Sheet();
    const api = { ...localeApi(), CreateRGBColor: () => ({}), GetSheets: () => [sheet], GetActiveSheet: () => sheet, GetSheet: () => sheet };
    const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'xlsx', { helpers: true }), api));
    expect(run('var c = Api.GetSheet("Kennzahlen").GetAllCharts()[0]; bh.format(c, {labels: true, number: "0.0%"});')).toEqual({ ok: null });
    expect(dLbls.numFmt.formatCode).toBe('0.0%');
    expect(dLbls.showVal).toBe(true);
    expect(dLbls.showPercent).toBe(false);
    expect(updated).toBeGreaterThan(0);
    expect(axes).toContainEqual(['0.0%', 'left']);
    axes.length = 0;
    expect(run('var c = Api.GetSheet("Kennzahlen").GetAllCharts()[0]; c.SetAxieNumFormat("0%");')).toEqual({ ok: null });
    expect(axes).toContainEqual(['0%', 'left']);
  });

  it('reicht GetAllElements an Word-Dokumenten nach', () => {
    class Doc {
      private items = ['A', 'B', 'C'];
      GetElementsCount() { return this.items.length; }
      GetElement(i: number) { return this.items[i]; }
    }
    const doc = new Doc();
    const api = { CreateRGBColor: () => ({}), GetDocument: () => doc };
    const out = JSON.parse(evaluate(wrapScript('return Api.GetDocument().GetAllElements();', 'docx', { helpers: true }), api));
    expect(out).toEqual({ ok: ['A', 'B', 'C'] });
  });
});

describe('Farben im Skript', () => {
  /** Verhält sich wie der Editor: SetColor will drei Zahlen, SetFill ein Füllobjekt; anderes wird still falsch */
  const setup = () => {
    const seen: unknown[] = [];
    class Paragraph {
      GetClassType = () => 'paragraph';
      SetColor(...a: unknown[]) { seen.push(['Farbe', ...a]); }
      SetFontSize(n: number) { seen.push(['Größe', n]); }
    }
    class Shape {
      GetClassType = () => 'shape';
      SetFill(f: any) { return f?.GetClassType?.() === 'fill' && (seen.push(['Füllung', f.color.v]), true); }
    }
    vi.stubGlobal('AscBuilder', { ApiParagraph: Paragraph, ApiShape: Shape });
    const Api: any = {
      p: new Paragraph(), s: new Shape(),
      CreateRGBColor: (...v: number[]) => ({ GetClassType: () => 'rgbColor', v }),
      CreateSolidFill: (color: unknown) => ({ GetClassType: () => 'fill', color }),
    };
    return { seen, go: (code: string) => readScriptResult(evaluate(wrapScript(code, 'docx', { helpers: true }), Api)) };
  };
  afterEach(() => vi.unstubAllGlobals());

  it('nimmt "#RRGGBB", Zahl, Farbobjekt und drei Zahlen und meint immer dieselbe Farbe', () => {
    const { seen, go } = setup();
    expect(go('[["#C80304"], [0xC80304], [Api.CreateRGBColor(200,3,4)], [200,3,4], [Api.CreateColorFromRGB(200,3,4)]].forEach(function (a) { Api.p.SetColor.apply(Api.p, a) })').error).toBeUndefined();
    expect(seen).toEqual(Array.from({ length: 5 }, () => ['Farbe', 200, 3, 4]));
    seen.length = 0;
    // Das zweite Skript im selben Dokument darf die Umrechnung nicht noch einmal darüberlegen
    expect(go('["#C80304", 0xC80304, Api.CreateRGBColor(200,3,4), Api.CreateSolidFill("#C80304")].forEach(function (c) { Api.s.SetFill(c) })').error).toBeUndefined();
    expect(seen).toEqual(Array.from({ length: 4 }, () => ['Füllung', [200, 3, 4]]));
  });

  it('meldet, was der Editor stillschweigend verwirft', () => {
    const { go, seen } = setup();
    expect(go('Api.p.SetColor("rot")').error).toContain('#RRGGBB');
    expect(go('Api.s.SetFill({})').error).toContain('hat nicht geklappt');
    expect(go('bh.format(Api.p, { pt: 14, color: "#000001" }); return bh.methods(Api.p)')).toEqual({ value: 'GetClassType' });
    expect(seen.slice(-2)).toEqual([['Größe', 28], ['Farbe', 0, 0, 1]]);
    expect(go('bh._img("x.png")').error).toContain('Feld images');
  });
});

describe('readScriptResult', () => {
  describe('Word: Listen, Vorlagen und Abstände, die der Editor sonst kommentarlos übergeht', () => {
    class Style { constructor(private name: string) {} GetName() { return this.name; } GetType() { return 'paragraph'; } }
    const styles = ['Normal', 'List Bullet', 'Heading 1'].map((n) => new Style(n));
    /** Wie im Editor: falsche Angaben liefern false und ändern nichts */
    class ParaPr { SetStyle(v: unknown): unknown { return v instanceof Style; } SetNumPr(): unknown { return false; } SetBullet(): unknown { return undefined; } }
    class Paragraph {
      num: unknown = 'liste';
      style = styles[1]!;
      after: number | undefined;
      Paragraph = { RemoveNumPr: () => void (this.num = null) };
      GetClassType() { return 'paragraph'; }
      GetStyle() { return this.style; }
      GetNumbering() { return this.num; }
      SetStyle(v: unknown): unknown { if (!(v instanceof Style)) return false; this.style = v; return true; }
      SetNumbering(v: unknown): unknown { if (!v) return false; this.num = v; return true; }
      SetNumPr(): unknown { return false; }
      SetBullet(): unknown { return undefined; }
      SetSpacing(v: unknown): unknown { if (typeof v !== 'number') throw new Error('Buchstabenabstand'); return true; }
      SetSpacingBefore() {}
      SetSpacingAfter(v: number) { this.after = v; }
      SetSpacingLine() {}
      GetParaPr() { return Object.assign(new ParaPr(), { Parent: this }); }
    }
    const setup = () => {
      const list = [new Paragraph(), new Paragraph()];
      const doc = { GetElement: (i: number) => list[i] ?? null, GetAllStyles: () => styles, GetStyle: (n: string) => styles.find((x) => x.GetName() === n) ?? null, GetAllParagraphs: () => list, CreateNumbering: () => ({ GetLevel: () => 'neu' }) };
      vi.stubGlobal('AscBuilder', { ApiParagraph: Paragraph, ApiParaPr: ParaPr });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'docx', { helpers: true }), { CreateRGBColor: () => ({}), GetDocument: () => doc }));
      return { list, run };
    };
    afterEach(() => vi.unstubAllGlobals());

    it('entfernt Aufzählungen auf jedem naheliegenden Weg', () => {
      for (const code of ['p.SetNumbering(null)', 'p.SetBullet(false)', 'p.SetNumPr(null)', 'p.GetParaPr().SetNumPr(null)', 'p.SetStyle("normal")', 'bh.format(p, {bullet: false})', 'bh.format(0, {bullet: false})']) {
        const { list, run } = setup();
        expect(run(`var p = Api.GetDocument().GetElement(0); ${code};`), code).toEqual({ ok: null });
        expect([list[0]!.num, list[0]!.style.GetName()], code).toEqual([null, 'Normal']);
        expect(list[1]!.num, code).toBe('liste');
      }
    });

    it('macht Aufzählungspunkte mit derselben Liste wie im übrigen Dokument', () => {
      const { list, run } = setup();
      list[0]!.num = null;
      list[0]!.style = styles[0]!;
      expect(run('bh.format(0, {bullet: true});')).toEqual({ ok: null });
      expect([list[0]!.num, list[0]!.style.GetName()]).toEqual(['liste', 'List Bullet']);
    });

    it('versteht Abstände und meldet Unbekanntes', () => {
      const { list, run } = setup();
      run('Api.GetDocument().GetElement(0).SetSpacing({after: 60}); bh.format([1], {gap: 3});');
      expect(list.map((p) => p.after)).toEqual([60, 60]);
      expect(run('Api.GetDocument().GetElement(0).SetStyle("Quatsch");').error).toMatch(/„Quatsch“ gibt es nicht\. Vorhanden: Normal/);
      expect(run('Api.GetDocument().GetElement(0).SetNumPr({});').error).toContain('bullet: true');
      expect(run('bh.format(9, {pt: 5});').error).toContain('Position 9');
    });
  });

  describe('Aufrufe, die der Editor sonst kommentarlos übergeht', () => {
    afterEach(() => {
      vi.unstubAllGlobals();
      // Die Korrekturen dürfen nie die Grundklasse aller Objekte treffen
      expect(Object.keys(Object.prototype)).toEqual([]);
    });
    const rgbOf = (r: number, g: number, b: number) => ({ r, g, b });
    const colors = { CreateRGBColor: rgbOf, CreateColorFromRGB: rgbOf, CreateSolidFill: (c: unknown) => ({ fill: c }), CreateNoFill: () => 'leer', CreateStroke: (w: number, f: unknown) => ({ w, f }) };

    it('Word: Ausrichtung, Abstände und false vom Editor', () => {
      const seen: unknown[] = [];
      class Paragraph {
        SetJc(v: string) { seen.push(v); }
        SetSpacingLine(v: number, rule: string) { seen.push([v, rule]); }
        SetSpacingAfter(v: number) { seen.push(v); }
        SetIndLeft(v: number) { seen.push(v); }
        AddElement(): unknown { return false; }
      }
      vi.stubGlobal('AscBuilder', { ApiParagraph: Paragraph });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'docx', { helpers: true }), { ...colors, GetDocument: () => ({ p: new Paragraph() }) }));
      expect(run('var p = Api.GetDocument().p; p.SetJc("justify"); p.SetJc("zentriert"); p.SetSpacingLine(1.5); p.SetSpacingLine(360);')).toEqual({ ok: null });
      expect(seen).toEqual(['both', 'center', [360, 'auto'], [360, 'auto']]);
      expect(run('Api.GetDocument().p.SetJc("mittelmaß");').error).toContain('gibt es nicht');
      expect(run('Api.GetDocument().p.SetSpacingAfter(6);').error).toContain('Zwanzigstel');
      expect(run('Api.GetDocument().p.SetIndLeft("1cm");').error).toBeTruthy();
      expect(run('Api.GetDocument().p.AddElement(1);').error).toBeTruthy();
    });

    it('Excel: Zahlenformate, Ausrichtung, Werte und Farben', () => {
      const seen: unknown[] = [];
      class Range {
        SetNumberFormat(v: string) { seen.push(v); }
        SetAlignHorizontal(v: string) { seen.push(v); return ['left', 'right', 'center', 'justify'].includes(v); }
        SetFillColor(v: unknown) { seen.push(v); }
        GetNumberFormat() { return this.at === 'T1' ? '@' : 'General'; }
        SetValue(v: unknown) { seen.push(v); }
        GetCount() { return 1; }
        constructor(private at = '') {}
      }
      const sheet = { GetRange: (at: string) => new Range(at) };
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'xlsx', { helpers: true }), { ...colors, GetSheets: () => [sheet], GetActiveSheet: () => sheet, GetLocale: () => 1031, SetLocale() {} }));
      const r = 'var r = Api.GetActiveSheet().GetRange("A1");';
      expect(run(`${r} r.SetNumberFormat("#.##0,00 €"); r.SetNumberFormat("Standard"); r.SetAlignHorizontal("Center"); r.SetFillColor("#FF0000");`)).toEqual({ ok: null });
      expect(seen).toEqual(['#,##0.00 €', 'General', 'center', { r: 255, g: 0, b: 0 }]);
      expect(run(`${r} r.SetNumberFormat("currency");`).error).toContain('kein Zahlenformat');
      expect(run(`${r} r.SetAlignHorizontal("distributed");`).error).toContain('Möglich');
      // Als Text formatierte Zellen behalten den Text
      seen.length = 0;
      expect(run(`${r} r.SetValue("1.234,50"); Api.GetActiveSheet().GetRange("T1").SetValue("1.234,50");`)).toEqual({ ok: null });
      expect(seen).toEqual([1234.5, '1.234,50']);
    });

    it('Seitenränder: rechnet cm und die Einheit von PowerPoint um und lehnt Unmögliches ab', () => {
      const seen: unknown[] = [];
      class Section { SetPageMargins(...v: number[]) { seen.push(v); } GetPageWidth() { return 11906; } GetPageHeight() { return 16838; } }
      vi.stubGlobal('AscBuilder', { ApiSection: Section });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'docx', { helpers: true }), { ...colors, GetDocument: () => ({ s: new Section() }) }));
      for (const v of [1134, 2, 720000]) expect(run(`Api.GetDocument().s.SetPageMargins(${[v, v, v, v].join()});`)).toEqual({ ok: null });
      expect(seen).toEqual([1, 2, 3].map(() => [1134, 1134, 1134, 1134]));
      expect(run('Api.GetDocument().s.SetPageMargins(6000, 1000, 6000, 1000);').error).toContain('keinen Platz');
    });

    it('gestaltet Tabellen, Zeilen und Zellen und reicht auf Folien fehlende Tabellenbefehle nach', () => {
      const seen: string[] = [];
      class Paragraph { constructor(private at: string) {} GetClassType() { return 'paragraph'; } SetBold(v: boolean) { seen.push(`${this.at} fett ${v}`); } }
      class Cell {
        constructor(private at: string) {}
        GetClassType() { return 'tableCell'; }
        GetContent() { return { GetAllParagraphs: () => [new Paragraph(this.at)] }; }
        SetShd(...v: unknown[]) { seen.push(`${this.at} Fläche ${v[0]}`); }
        SetCellBorderTop(w: number) { seen.push(`${this.at} oben ${w.toFixed(2)}`); }
        SetCellBorderBottom(w: number) { seen.push(`${this.at} unten ${w.toFixed(2)}`); }
        SetCellBorderLeft() {}
        SetCellBorderRight() {}
      }
      class Row { constructor(private r: number) {} GetClassType() { return 'tableRow'; } GetCellsCount() { return 2; } GetCell(c: number) { return new Cell(`${this.r}${c}`); } }
      class Table { GetClassType() { return 'table'; } GetRow(r: number) { return r < 2 ? new Row(r) : null; } }
      class Slide { GetAllShapes() { return []; } GetAllDrawings() { return []; } }
      class Presentation { GetSlidesCount() { return 1; } GetSlideByIndex() { return new Slide(); } }
      vi.stubGlobal('AscBuilder', {});
      const run = (code: string) => { seen.length = 0; return JSON.parse(evaluate(wrapScript(`var t = Api.CreateTable(2, 2); ${code}`, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => new Presentation(), CreateTable: () => new Table() })); };
      expect(run('bh.format(t.GetRow(0), {bold: true, fill: "#2E7D32"});')).toEqual({ ok: null });
      expect(seen).toEqual(['00 Fläche clear', '00 fett true', '01 Fläche clear', '01 fett true']);
      // 3 pt sind auf Folien 1,06 mm
      expect(run('bh.format(t.GetCell(1, 1), {line: "#000000", lineWidth: 3}); return [t.GetRowsCount(), t.GetColumnsCount()];')).toEqual({ ok: [2, 2] });
      expect(seen).toEqual(['11 oben 1.06', '11 unten 1.06']);
      expect(run('t.SetTableBorderTop("single", 24, 0, 255, 0, 0);')).toEqual({ ok: null });
      expect(seen).toEqual(['00 oben 1.06', '01 oben 1.06']);
    });

    it('färbt Diagramme: ohne Nummer alle Reihen, auch mit vertauschten Angaben', () => {
      const seen: unknown[] = [];
      class Chart {
        GetClassType() { return 'chart'; }
        GetAllSeries() { return [0, 1]; }
        SetSeriesFill(_f: unknown, n: number) { if (n > 1) return false; seen.push(['reihe', n]); return true; }
        SetDataPointFill(_f: unknown, s: number, p: number) { seen.push(['punkt', s, p]); return true; }
        SetLegendPos(v: string) { seen.push(['legende', v]); return true; }
        SetTitle(t: string, sz: number) { seen.push(['titel', t, sz]); }
        SetShowDataLabels(v: boolean) { seen.push(['werte', v]); return true; }
        SetAxieNumFormat(f: string, a: string) { if (a === 'left') seen.push(['format', f]); }
        SetSeriaNumFormat() { return true; }
      }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(run('bh.format(Api.c, {fill: "#ED7D31"}); Api.c.SetSeriesFill(1, "#ED7D31"); Api.c.SetLegendPos("b");')).toEqual({ ok: null });
      expect(seen).toEqual([['reihe', 0], ['reihe', 1], ['reihe', 1], ['legende', 'bottom']]);
      seen.length = 0;
      expect(run('bh.format(Api.c, {fill: ["#1E5631", "#ED7D31"], title: "Umsatz", legend: "right", labels: false, number: "#,##0 €"});')).toEqual({ ok: null });
      expect(seen).toEqual([['reihe', 0], ['reihe', 1], ['titel', 'Umsatz', 14], ['legende', 'right'], ['werte', false], ['format', '#,##0 €']]);
      expect(run('bh.format(Api.c, {pt: 12});').error).toContain('bh.format (Diagramm)');
      expect(run('bh.format(Api.c, {colors: ["#111111"]});').error).toContain('nimm „fill“');
    });

    it('färbt bei einreihigen Diagrammen per Liste einzelne Punkte und schützt Word vor winziger Schrift', () => {
      const seen: unknown[] = [];
      class Chart {
        GetClassType() { return 'chart'; }
        GetAllSeries() { return [0]; }
        SetDataPointFill(_f: unknown, s: number, p: number) { seen.push([s, p]); return true; }
        SetSeriesFill() { return true; }
      }
      class Paragraph {
        GetClassType() { return 'paragraph'; }
        SetFontSize(n: number) { seen.push(['pt', n]); }
      }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart, ApiParagraph: Paragraph });
      const runSlide = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(runSlide('bh.format(Api.c, {fill: ["#112233", "#445566"]});')).toEqual({ ok: null });
      expect(seen).toEqual([[0, 0], [0, 1]]);
      seen.length = 0;
      const runWord = (code: string) => JSON.parse(evaluate(wrapScript(code, 'docx', { helpers: true }), { ...colors, GetDocument: () => ({}), p: new Paragraph() }));
      expect(runWord('bh.format(Api.p, {pt: 7});').error).toContain('unter 9 pt');
      expect(runWord('bh.format(Api.p, {pt: 9});')).toEqual({ ok: null });
      expect(seen).toEqual([['pt', 18]]);
    });

    it('zeichnet Diagramme nach dem Färben neu und nennt bei falscher Reihe die vorhandenen', () => {
      let drawn = 0;
      class Chart { Chart = { handleUpdateInternalChart: () => void drawn++ }; GetChartType() { return 'doughnut'; } GetAllSeries() { return [1]; } SetSeriesFill(_f: unknown, n: number) { return n === 0; } SetDataPointFill() { return true; } }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(run('Api.c.SetDataPointFill("#1F4E79", 0, 0); Api.c.SetSeriesFill("#1F4E79", 0);')).toEqual({ ok: null });
      expect(drawn).toBe(2);
      expect(run('Api.c.SetSeriesFill("#1F4E79", 1);').error).toContain('(doughnut) hat 1 Reihe');
    });

    it('färbt genau den genannten Punkt und stellt auch das Format der Beschriftungen um', () => {
      type Point = { idx: number; spPr: { c: unknown } };
      const point = (idx: number): Point => ({ idx, spPr: { c: 'alt' } });
      const series = { idx: 0, dPt: [point(3)], getNumPts: () => [1, 2, 3, 4], dLbls: { numFmt: { code: 'T€', linked: true, setFormatCode(v: string) { this.code = v; }, setSourceLinked(v: boolean) { this.linked = v; } } } };
      // Verhält sich wie der Editor: dPt wird nach Position statt nach idx angesprochen
      class Chart {
        Chart = { getAllSeries: () => [series], handleUpdateInternalChart() {} };
        GetChartType() { return 'pie'; }
        GetAllSeries() { return [1]; }
        SetDataPointFill(f: unknown, _s: number, n: number) { if (n >= 4) return false; if (!series.dPt[n]) series.dPt.push(point(n)); (series.dPt[n] ?? series.dPt.at(-1)!).spPr.c = f; return true; }
        SetSeriaNumFormat() { return true; }
      }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(run('Api.c.SetDataPointFill("#112233", 0, 0);')).toEqual({ ok: null });
      expect(series.dPt.map((d) => [d.idx, d.spPr.c === 'alt'])).toEqual([[0, false], [3, true]]);
      expect(run('Api.c.SetDataPointFill("#112233", 3);')).toEqual({ ok: null });
      expect(series.dPt.map((d) => [d.idx, d.spPr.c === 'alt'])).toEqual([[0, false], [3, false]]);
      expect(run('Api.c.SetDataPointFill("#112233", 0, 9);').error).toContain('punkt ab 0');
      expect(run("Api.c.SetSeriaNumFormat('0 \"€\"', 0);")).toEqual({ ok: null });
      expect(series.dLbls.numFmt).toMatchObject({ code: '0 "€"', linked: false });
    });

    it('schaltet Beschriftungen auch dort um, wo sie an den Reihen eingestellt sind', () => {
      const labels = (code: string) => ({ val: true, pct: false, numFmt: { formatCode: code }, setShowVal(v: boolean) { this.val = v; }, setShowPercent(v: boolean) { this.pct = v; }, setShowSerName() {}, setShowCatName() {} });
      const series = [{ idx: 0, dLbls: labels('#,##0') }, { idx: 1, dLbls: labels('0%') }];
      class Chart { Chart = { getAllSeries: () => series, handleUpdateInternalChart() {} }; SetShowDataLabels() { return true; } }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => { expect(JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }))).toEqual({ ok: null }); return series.map((s) => [s.dLbls.val, s.dLbls.pct]); };
      expect(run('Api.c.SetShowDataLabels(false);')).toEqual([[false, false], [false, false]]);
      expect(run('Api.c.SetShowDataLabels(true);')).toEqual([[true, false], [false, true]]);
      expect(run('Api.c.SetShowDataLabels(false, false, true, false);')).toEqual([[true, false], [true, false]]);
    });

    it('stellt im Kreisdiagramm jede Beschriftung um: Euro zeigt den Wert, Prozent den Anteil', () => {
      const label = (idx: number) => ({ idx, showVal: false, showPercent: true, numFmt: { code: '0%', setFormatCode(v: string) { this.code = v; }, setSourceLinked() {} }, setShowVal(v: boolean) { this.showVal = v; }, setShowPercent(v: boolean) { this.showPercent = v; } });
      const dLbls = { ...label(-1), dLbl: [label(0), label(1)] };
      class Chart { Chart = { getAllSeries: () => [{ idx: 0, dLbls }], handleUpdateInternalChart() {} }; GetAllSeries() { return [1]; } SetAxieNumFormat() { return true; } SetSeriaNumFormat() { return true; } SetDataPointNumFormat() { return true; } }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => { expect(JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }))).toEqual({ ok: null }); return [dLbls, ...dLbls.dLbl].map((l) => `${l.numFmt.code} ${l.showVal ? 'Wert' : ''}${l.showPercent ? 'Anteil' : ''}`); };
      expect(run("bh.numbers(Api.c, '0.0%');")).toEqual(['0.0% Anteil', '0.0% Anteil', '0.0% Anteil']);
      expect(run("Api.c.SetDataPointNumFormat('0 €', 0, 1);")).toEqual(['0.0% Anteil', '0.0% Anteil', '0 € Wert']);
      expect(run("bh.numbers(Api.c, '0 €');")).toEqual(['0 € Wert', '0 € Wert', '0 € Wert']);
    });

    it('lässt aus T€ nicht einfach € werden, erst nach dem Umrechnen', () => {
      const numFmt = { formatCode: '#,##0" T€"', setFormatCode(v: string) { this.formatCode = v; }, setSourceLinked() {} };
      class Chart { Chart = { getAllSeries: () => [{ idx: 0, dLbls: { numFmt } }], handleUpdateInternalChart() {} }; GetAllSeries() { return [1]; } SetAxieNumFormat() { return true; } SetSeriaNumFormat() { return true; } SetSeriaValues() { return true; } }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(run("bh.numbers(Api.c, '#,##0 €');").error).toContain('stehen in T€');
      expect(numFmt.formatCode).toContain('T€');
      expect(run("bh.numbers(Api.c, '#,##0.0 \"T€\"');")).toEqual({ ok: null });
      expect(run("Api.c.SetSeriaValues([420000], 0); bh.numbers(Api.c, '#,##0 €');")).toEqual({ ok: null });
      expect(numFmt.formatCode).toBe('#,##0 €');
    });

    it('verkleinert Säulenbeschriftungen nach Umrechnung oder blendet sie bei Platzmangel zugunsten der Achse aus', () => {
      const makeSeries = (pts: number[], size: number) => {
        const dr = { FontSize: size, SetFontSize(v: number) { this.FontSize = v; } };
        const dLbls = {
          showVal: true,
          numFmt: { formatCode: '#,##0 "T€"', setFormatCode(v: string) { this.formatCode = v; }, setSourceLinked() {} },
          txPr: { content: { Content: [{ Pr: { DefaultRunPr: dr } }] } },
          setShowVal(v: boolean) { this.showVal = v; },
          setShowPercent() {},
        };
        return { idx: 0, pts, dr, dLbls, getNumPts() { return this.pts; } };
      };
      const s1 = makeSeries([420, 480, 510, 590], 16);
      const s2 = makeSeries([460, 530, 580, 640], 16);
      const valAx = { bDelete: true };
      class Chart {
        width = 30.67 * 360000;
        Chart = { getAllSeries: () => [s1, s2], chart: { plotArea: { valAx } }, handleUpdateInternalChart() {} };
        GetChartType() { return 'bar'; }
        GetWidth() { return this.width; }
        GetAllSeries() { return [s1, s2]; }
        SetSeriaValues(v: number[], i: number) { ([s1, s2][i]!).pts = v; return true; }
        SetSeriaNumFormat() { return true; }
        SetAxieNumFormat() { return true; }
      }
      const chart = new Chart();
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: chart }));
      expect(run('Api.c.SetSeriaValues([420000, 480000, 510000, 590000], 0); Api.c.SetSeriaValues([460000, 530000, 580000, 640000], 1); bh.numbers(Api.c, "#,##0 €");')).toEqual({ ok: null });
      expect(s1.dr.FontSize).toBeLessThan(16);
      expect(s1.dr.FontSize).toBeGreaterThanOrEqual(7.5);
      expect(s1.dLbls.showVal).toBe(true);
      // Auf sehr schmaler Fläche weicht die Beschriftung der Wertachse
      chart.width = 8 * 360000;
      expect(run('bh.numbers(Api.c, "#,##0.00 €");')).toEqual({ ok: null });
      expect(s1.dLbls.showVal).toBe(false);
      expect(valAx.bDelete).toBe(false);
    });

    it('zeigt Diagrammwerte, Kategorien und Format direkt in bh.outline()', () => {
      const series = { tx: { strRef: { strCache: { pts: [{ val: '2026' }] } } }, cat: { strRef: { strCache: { pts: [{ val: 'Q1' }, { val: 'Q2' }] } } }, getNumPts: () => [{ val: 420 }, { val: 480 }], dLbls: { numFmt: { formatCode: '#,##0 "T€"' } } };
      const chart = { GetClassType: () => 'chart', GetChartType: () => 'bar', GetPosX: () => 0, GetPosY: () => 0, GetWidth: () => 3600000, GetHeight: () => 3600000, Chart: { getAllSeries: () => [series] } };
      const slide = { GetAllDrawings: () => [chart] };
      const pres = { GetWidth: () => 12192000, GetHeight: () => 6858000, GetSlidesCount: () => 1, GetSlideByIndex: () => slide };
      const res = JSON.parse(evaluate(wrapScript('return bh.outline();', 'pptx', { helpers: true }), { ...colors, GetPresentation: () => pres }));
      expect(res.ok.shapes[0].chart).toEqual({ type: 'bar', categories: ['Q1', 'Q2'], series: [{ name: '2026', values: [420, 480], format: '#,##0 "T€"' }] });
    });

    it('nimmt bei SetSeriaValues, SetSeriaNumFormat, SetSeriaName vertauschte Angaben und bei SetTitle Standardgröße', () => {
      const seen: unknown[] = [];
      class Chart {
        Chart = { getAllSeries: () => [], handleUpdateInternalChart() {} };
        SetSeriaValues(v: unknown, i: unknown) { seen.push(['val', v, i]); return true; }
        SetSeriaNumFormat(f: unknown, i: unknown) { seen.push(['fmt', f, i]); return true; }
        SetSeriaName(n: unknown, i: unknown) { seen.push(['name', n, i]); return true; }
        SetTitle(t: unknown, sz: unknown) { seen.push(['title', t, sz]); return true; }
      }
      vi.stubGlobal('AscBuilder', { ApiChart: Chart });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => ({}), c: new Chart() }));
      expect(run('Api.c.SetSeriaValues(0, [100, 200]); Api.c.SetSeriaNumFormat(0, "#,##0 €"); Api.c.SetSeriaName(1, "2026"); Api.c.SetTitle("Umsatz");')).toEqual({ ok: null });
      expect(seen).toEqual([['val', [100, 200], 0], ['fmt', '#,##0 €', 0], ['name', '2026', 1], ['title', 'Umsatz', 14]]);
    });

    it('GetSlide zählt wie bh.outline ab 1', () => {
      class Slide { constructor(public n: number) {} GetAllShapes() { return []; } GetAllDrawings() { return []; } }
      class Presentation { GetSlidesCount() { return 2; } GetSlideByIndex(i: number) { return i < 2 ? new Slide(i) : null; } }
      vi.stubGlobal('AscBuilder', {});
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => new Presentation(), CreateTable: () => ({}) }));
      expect(run('return [Api.GetSlide(1).n, Api.GetPresentation().GetSlide(2).n];')).toEqual({ ok: [0, 1] });
      for (const n of [0, 3]) expect(run(`Api.GetSlide(${n});`).error).toContain('ab 1 (vorhanden: 1 bis 2)');
    });

    it('Folien: Maße in cm, Rahmenfarbe und false vom Editor', () => {
      const seen: unknown[] = [];
      class Shape {
        SetPosition(x: number, y: number) { seen.push([x, y]); }
        SetLine(v: unknown) { seen.push(v); return typeof v === 'object'; }
      }
      class Presentation { RemoveSlides() { return false; } }
      vi.stubGlobal('AscBuilder', { ApiShape: Shape });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => new Presentation(), CreateShape: () => new Shape() }));
      expect(run('var s = Api.CreateShape("rect"); s.SetPosition(2, 4); s.SetLine("#000000");')).toEqual({ ok: null });
      expect(seen[0]).toEqual([720000, 1440000]);
      expect(run('Api.CreateShape("rect").SetPosition({x: 1});').error).toContain('cm');
      expect(run('Api.GetPresentation().RemoveSlides(99);').error).toBeTruthy();
    });

    it('Excel: Spaltenbreite am Bereich nimmt nur das Maß, ein Bereich ist keine Liste', () => {
      const seen: unknown[] = [];
      class Range { SetColumnWidth(w: number) { seen.push(w); } }
      const sheet = { GetRange: () => new Range() };
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'xlsx', { helpers: true }), { ...colors, GetSheets: () => [sheet], GetActiveSheet: () => sheet, GetLocale: () => 1031, SetLocale() {} }));
      const r = 'var r = Api.GetActiveSheet().GetRange("A1");';
      expect(run(`${r} r.SetColumnWidth(0, 4);`).error).toContain('nur das Maß');
      expect(run(`${r} for (var i = 0; i < r.length; i++) {}`).error).toContain('ForEach');
      expect(run(`${r} r.SetFreezePanes();`).error).toContain('FreezeRows');
      expect(seen).toEqual([]);
    });

    it('Folien: „kein Punkt“ steht ausdrücklich da, sonst erbt der Absatz ihn', () => {
      const seen: unknown[] = [];
      class Paragraph { SetBullet(v: unknown) { seen.push(v); } SetNumbering() { seen.push('geerbt'); } }
      vi.stubGlobal('AscBuilder', { ApiParagraph: Paragraph });
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, CreateNumbering: (t: string) => ({ Bullet: t }), GetPresentation: () => new (class {})(), p: () => new Paragraph() }));
      expect(run('Api.p().SetBullet(false); Api.p().SetNumbering(null);')).toEqual({ ok: null });
      expect(seen).toEqual([{ Bullet: 'None' }, { Bullet: 'None' }]);
    });

    it('bh-Hilfen lehnen unbekannte Optionen ab', () => {
      const run = (code: string) => JSON.parse(evaluate(wrapScript(code, 'pptx', { helpers: true }), { ...colors, GetPresentation: () => new (class {})() }));
      expect(run('bh.box(1, {text: "x", size: 12});').error).toContain('nimm „pt“');
    });
  });

  it('unterscheidet Wert, Fehler und ausgebliebene Antwort', () => {
    expect(readScriptResult('{"ok":[1,2]}')).toEqual({ value: [1, 2] });
    expect(readScriptResult('{"ok":null}')).toEqual({ value: null });
    expect(readScriptResult('{"error":"kaputt"}')).toEqual({ error: 'kaputt' });
    expect(readScriptResult(undefined).error).toContain('Syntaxfehler');
    expect(readScriptResult({ ok: 1 }).error).toBeTruthy();
    for (const raw of ['kein JSON', 'null', '']) expect(readScriptResult(raw).error).toContain('nicht lesbar');
  });
});

const TRICKY = 'Er sagte "nein" \\ \'doch\' </script><!-- ${x} `y` \u2028\u2029 ÄÖ';

describe('Hilfen im Skript', () => {
  it('PowerPoint: GetDocument meint die Präsentation, und Methoden am falschen Objekt werden zugeordnet', () => {
    const slide = { SetBackground() {}, GetAllShapes: () => [] };
    const run = (code: string) => readScriptResult(evaluate(wrapScript(code, 'pptx', { helpers: true }), { GetPresentation: () => ({ GetAllSlides: () => [slide], GetSlideByIndex: () => slide, GetSlidesCount: () => 1 }) }));
    expect(run('return Api.GetDocument().GetAllSlides().length')).toEqual({ value: 1 });
    expect(run('return Api.GetAllSlides()').near?.[0]).toBe('GetAllSlides (an Api.GetPresentation())');
  });

  describe('Word-Tabellen', () => {
    const HEAD = ['Pos.', 'Artikel', 'Menge', 'Einzelpreis', 'Gesamt'];
    /** Nachbau der benutzten Teile einer Word-Tabelle; Summenzeilen haben verbundene Zellen */
    function word() {
      const rows = [HEAD, ['1', 'Notebook', '5', '1.149,00 €', '5.745,00 €'], ['2', 'Einrichtung', '1', '450,00 €', '450,00 €'], ['Netto', '6.195,00 €'], ['Gesamtbetrag', '7.372,05 €']].map((r) => [...r]);
      const cell = (row: string[], c: number) => ({
        GetContent: () => ({ GetText: () => `${row[c]}\r\n`, GetElement: () => ({ GetElement: () => null, RemoveAllElements: () => (row[c] = ''), AddText: (v: string) => void (row[c] = v) }) }),
      });
      const table = {
        GetClassType: () => 'table',
        GetRowsCount: () => rows.length,
        GetRow: (k: number) =>
          rows[k] && {
            GetCellsCount: () => rows[k]!.length,
            GetCell: (c: number) => cell(rows[k]!, c),
            AddRows: (n: number, before: boolean) => rows.splice(before ? k : k + 1, 0, ...Array.from({ length: n }, () => rows[k]!.map(() => ''))),
          },
      };
      const run = (code: string) => readScriptResult(evaluate(wrapScript(code, 'docx', { helpers: true }), { GetDocument: () => ({ GetElement: () => table, GetElementsCount: () => 1 }) }));
      return { rows, run };
    }

    it('fügt eine Zeile vor einem Text ein und füllt Summen über ihre Beschriftung', () => {
      const { rows, run } = word();
      expect(run('bh.row(0, ["3","Monitor","5","229,00 €","1.145,00 €"], "Netto"); bh.cell(0, "Netto", "7.340,00 €"); bh.cell(0, "gesamtbetrag", "8.734,60 €"); bh.cell(0, "Notebook", "Menge", 6);').error).toBeUndefined();
      expect(rows).toEqual([HEAD, ['1', 'Notebook', '6', '1.149,00 €', '5.745,00 €'], ['2', 'Einrichtung', '1', '450,00 €', '450,00 €'], ['3', 'Monitor', '5', '229,00 €', '1.145,00 €'], ['Netto', '7.340,00 €'], ['Gesamtbetrag', '8.734,60 €']]);
    });

    it('nimmt weiter Nummern, auch die Spalte der letzten Zelle in verbundenen Zeilen', () => {
      const { rows, run } = word();
      expect(run('bh.row(0, ["0","Tasche","1","20,00 €","20,00 €"], 1); bh.cell(0, 4, 4, "a"); bh.cell(0, -1, "Gesamt", "b"); bh.cell(0, "2", 2, "9");').error).toBeUndefined();
      expect(rows.map((r) => r.join('|'))).toEqual([HEAD.join('|'), '0|Tasche|1|20,00 €|20,00 €', '1|Notebook|9|1.149,00 €|5.745,00 €', '2|Einrichtung|1|450,00 €|450,00 €', 'Netto|a', 'Gesamtbetrag|b']);
    });

    it.each([
      ['bh.cell(0, "Notebook", "6")', /Zeile 1 hat mehrere Werte, nenne die Spalte: bh\.cell\(tabelle, zeile, "Menge", text\)/],
      ['bh.cell(0, 4, "8.285,00 €")', /Die Spalte fehlt.*Vorhanden:[^]*Zeile 3: Netto \| 6\.195,00 €/],
      ['bh.cell(0, 2, "Netto", "8.285,00 €")', /Die Spalte „Netto“ gibt es nicht\. „Netto“ steht in Zeile 3: bh\.cell\(tabelle, "Netto", text\)/],
      ['bh.cell(0, "Rabatt", "1")', /Eine Zeile mit „Rabatt“ gibt es nicht/],
      ['bh.cell(0, "0 €", "1")', /„0 €“ steht in mehreren Zeilen \(1, 2, 3\)/],
      ['bh.cell(0, 1, 5, "1")', /Zelle 1, 5 gibt es nicht/],
      ['bh.cell(0, 9, 0, "1")', /Zeile 9 gibt es nicht/],
      ['bh.row(0, ["3","Monitor","5","229","1145","zu viel"], "Netto")', /keine Zeile mit 6 Werten/],
      ['bh.row(0, ["3","Monitor","5","229","1145"])', /keine Zeile mit 5 Werten/],
    ])('ändert bei einem Fehler nichts und nennt die Zeilen: %s', (code, message) => {
      const { rows, run } = word();
      const before = JSON.stringify(rows);
      expect(run(code).error).toMatch(message);
      expect(JSON.stringify(rows)).toBe(before);
    });
  });
});

describe('editScript', () => {
  const run = (kind: LiveKind, spec: Parameters<typeof editScript>[1], api: unknown) => readScriptResult(evaluate(wrapScript(editScript(kind, spec)!, kind), api));

  it('Word: übergibt Sonderzeichen unverändert und stellt die Änderungsverfolgung zurück', () => {
    const calls: unknown[] = [];
    let text = `Vor ${TRICKY} nach`;
    let track = false;
    const doc = {
      IsTrackRevisions: () => track,
      SetTrackRevisions: (v: boolean) => (calls.push(['track', v]), (track = v)),
      Search: (s: string) => (text.includes(s) ? [{ AddComment: (t: string, author: string) => (calls.push(['comment', t, author]), true) }] : []),
      SearchAndReplace: (o: any) => (calls.push(['replace', o.searchString, o.replaceString]), (text = text.replace(o.searchString, () => o.replaceString))),
    };
    const spec = { replacements: [{ find: TRICKY, replace: 'neu "$&"' }], comments: [{ find: 'nach', text: TRICKY }], trackChanges: true };
    expect(run('docx', spec, { GetDocument: () => doc })).toEqual({ value: true });
    expect(calls).toEqual([['track', true], ['replace', TRICKY, 'neu "$&"'], ['comment', TRICKY, 'Browser Harness'], ['track', false]]);
    expect(run('docx', { replacements: [{ find: 'fehlt', replace: 'x' }] }, { GetDocument: () => doc }).error).toBe('Fundstelle nicht eindeutig');
  });

  it('Excel: setzt Zahlen, Wahrheitswerte, Formeln und Text ohne Umdeutung', () => {
    const values: Record<string, unknown> = {};
    const sheet = {
      GetRange: (a: string) => ({ SetValue: (v: unknown) => (values[a] = v), ClearContents: () => (values[a] = null), GetNumberFormat: () => (a === 'A7' ? '@' : 'General') }),
    };
    const api = { ...localeApi(), GetSheets: () => [sheet], GetSheet: (n: string) => (n === TRICKY ? sheet : null) };
    const cells = [
      { cell: 'A1', value: 1.5 },
      { cell: 'A2', value: true },
      { cell: 'A3', value: '=SUM(A1:A2)' },
      { cell: 'A4', formula: '=A1*2' },
      { cell: 'A5', value: TRICKY, sheet: TRICKY },
      { cell: 'A6', value: null },
      { cell: 'A7', value: '007' },
      { cell: 'A8', value: '007' },
    ];
    expect(run('xlsx', { cells }, api)).toEqual({ value: true });
    expect(values).toEqual({ A1: 1.5, A2: '=TRUE()', A3: '=SUM(A1:A2)', A4: '=A1*2', A5: `'${TRICKY}`, A6: null, A7: '007', A8: "'007" });
    expect(run('xlsx', { cells: [{ cell: 'A1', sheet: 'fehlt', value: 1 }] }, api).error).toBe('Blatt fehlt');
  });

  it('PowerPoint: ersetzt über Laufgrenzen hinweg und verlangt Eindeutigkeit', () => {
    const run_ = (initial: string) => {
      const r = { text: initial, GetClassType: () => 'run', GetText: () => r.text, ClearContent: () => (r.text = ''), AddText: (t: string) => (r.text += t) };
      return r;
    };
    const runs = [run_('Jahr "20'), run_('25" </script>'), run_(' Ende')];
    const content = { GetElementsCount: () => 1, GetElement: () => ({ GetClassType: () => 'paragraph', GetElementsCount: () => runs.length, GetElement: (i: number) => runs[i] }) };
    const slide = { GetAllShapes: () => [{ GetDocContent: () => content }], GetAllTables: () => [] };
    const api = { GetPresentation: () => ({ GetSlidesCount: () => 1, GetSlideByIndex: () => slide }) };
    expect(run('pptx', { replacements: [{ find: '"2025" </script>', replace: TRICKY }] }, api)).toEqual({ value: true });
    expect(runs.map((r) => r.text)).toEqual([`Jahr ${TRICKY}`, '', ' Ende']);
    expect(run('pptx', { replacements: [{ find: 'e', replace: 'E' }] }, api).error).toBe('Fundstelle nicht eindeutig');
  });

  it('gibt auf, wenn die Suche des Editors den Text anders deuten würde', () => {
    for (const t of ['a\nb', 'a\rb', 'a\tb', 'a^b']) {
      for (const kind of KINDS) expect(editScript(kind, { replacements: [{ find: t, replace: 'x' }] })).toBeNull();
      expect(editScript('docx', { replacements: [{ find: 'x', replace: t }] })).toBeNull();
      expect(editScript('docx', { comments: [{ find: t, text: 'x' }] })).toBeNull();
    }
    expect(editScript('docx', { replacements: [{ find: 'a'.repeat(251), replace: 'x' }] })).toBeNull();
    expect(editScript('pptx', { replacements: [{ find: 'a'.repeat(251), replace: 'x' }] })).not.toBeNull();
    // Kommentartexte dürfen Umbrüche enthalten
    expect(editScript('docx', { comments: [{ find: 'x', text: 'Zeile\nZeile' }] })).not.toBeNull();
  });

  // FEHLER in office-live.ts (editScript): Nutzertext steht wörtlich im Skript; der Editor lehnt Code mit „import “ ab
  it('schreibt auch bei entsprechendem Inhalt kein „import “ in den Code', () => {
    const code = wrapScript("return 'Kosten import und export'", 'docx');
    expect(code).not.toContain('import ');
    expect(readScriptResult(evaluate(code, {})).value).toBe('Kosten import und export');
  });
});

describe('selectionScript und liveKind', () => {
  it('meldet die Auswahl je Dokumentart', () => {
    const run = (kind: LiveKind, api: object) => readScriptResult(evaluate(wrapScript(selectionScript(kind), kind), api)).value;
    const word = (text: string) => ({ GetDocument: () => ({ GetRangeBySelect: () => ({ GetText: () => text }) }) });
    expect(run('docx', word('Absatz'))).toEqual({ where: '', text: 'Absatz' });
    expect(run('docx', word('  \n'))).toBeNull();
    expect(run('docx', word('a'.repeat(5000)))).toEqual({ where: '', text: 'a'.repeat(4000) });
    const sheet = { ...localeApi(), GetActiveSheet: () => ({ GetName: () => 'Umsatz' }), GetSelection: () => ({ GetAddress: () => 'A1:B2', GetCount: () => 4, GetValue: () => [['a', 'b'], ['1', '2']] }) };
    expect(run('xlsx', sheet)).toEqual({ where: 'Blatt Umsatz, A1:B2', text: 'a\tb\n1\t2', single: false });
    expect(run('pptx', { GetPresentation: () => ({ GetCurSlideIndex: () => 2 }) })).toEqual({ where: 'Folie 3', text: '', single: true });
  });

  it('kennt nur die drei Formate', () => {
    expect(['a.docx', 'o/b.XLSX', 'c.pptx'].map(liveKind)).toEqual(['docx', 'xlsx', 'pptx']);
    expect(['a.docm', 'a.doc', 'a.pdf', 'docx'].map(liveKind)).toEqual([null, null, null, null]);
  });
});

// ───────────── Werkzeuge mit geöffnetem Dokument ─────────────

const documents = createDocumentService();
type Call = { path: string; code: string; open: boolean };

/** Editor-Ersatz: merkt sich die Aufrufe und antwortet mit dem vorgegebenen Ergebnis */
function live(answer: () => Promise<{ result: unknown; bytes?: Uint8Array } | null>) {
  const calls: Call[] = [];
  const service: LiveOfficeService = { run: async (path, code, opts) => (calls.push({ path, code, open: opts.open }), answer()) };
  return { calls, service };
}

async function agentRun(fs: MemoryFs, call: { name: string; arguments: Record<string, unknown> }, liveOffice: LiveOfficeService) {
  const agent = new Agent({
    model: new ScriptedModel([{ tools: [{ name: 'Read', arguments: { path: call.arguments.path } }] }, { tools: [call] }]),
    profile: profileFor('testmodell'),
    fs,
    tools: createDefaultTools(),
    host: autoHost,
    services: { documents, textCache: new MemoryTextCache(), liveOffice },
  });
  agent.setMode('auto');
  await agent.send('los');
  return String(agent.state.messages.filter((m) => m.role === 'tool').at(-1)!.content);
}

const word = (text: string) => documents.create({ format: 'docx', markdown: text });
const textOf = async (fs: MemoryFs) => (await documents.extract(await fs.readFile('a.docx'), 'a.docx', { maxChars: 1000 })).text;
const edit = { name: 'OfficeEdit', arguments: { path: 'a.docx', replacements: [{ find: 'alt', replace: 'neu' }] } };
const folder = async () => new MemoryFs('P', { 'a.docx': await word('Stand alt') });

describe('OfficeEdit bei geöffnetem Dokument', () => {
  it('ändert im Editor und schreibt die Datei dann nicht selbst', async () => {
    const fs = await folder();
    const l = live(async () => ({ result: '{"ok":true}', bytes: new Uint8Array([1]) }));
    expect(await agentRun(fs, edit, l.service)).toContain('a.docx geändert (1 Stelle)');
    expect(l.calls).toMatchObject([{ path: 'a.docx', open: true }]);
    expect(l.calls[0]!.code).toContain('"find":"alt"');
    expect(await textOf(fs)).toContain('Stand alt');
  });

  it('schreibt selbst, wenn der Editor nicht nutzbar ist, scheitert oder nichts speichert', async () => {
    for (const answer of [null, { result: '{"ok":true}' }, { result: '{"error":"nein"}', bytes: new Uint8Array([1]) }, { result: undefined }]) {
      const fs = await folder();
      await agentRun(fs, edit, live(async () => answer).service);
      expect(await textOf(fs), JSON.stringify(answer)).toContain('Stand neu');
    }
  });
});

describe('OfficeScript', () => {
  const script = (code = 'return 1', description = 'Teständerung') => ({ name: 'OfficeScript', arguments: { path: 'a.docx', code, description } });

  it('verlangt eine deutsche Beschreibung und fasst Skripte zur Not selbst zusammen', async () => {
    const out = await agentRun(await folder(), { name: 'OfficeScript', arguments: { path: 'a.docx', code: 'return 1' } }, live(async () => ({ result: '{"ok":1}' })).service);
    expect(out).toMatch(/description/i);
    expect(summarizeScript('return bh.outline()', 'Angebot.docx')).toContain('Aufbau von Angebot.docx');
    expect(summarizeScript('bh.format(c, {fill: "#111111"}); bh.numbers(c, "0 €")', 'Bericht.pptx')).toContain('Diagramm anpassen');
  });

  it('meldet Rückgabe und Textänderungen', async () => {
    const bytes = await word('Stand neu');
    const l = live(async () => ({ result: '{"ok":{"n":2}}', bytes }));
    const out = await agentRun(await folder(), script(), l.service);
    expect(out).toContain('Rückgabe: {"n":2}');
    expect(out).toContain('- Stand alt');
    expect(out).toContain('+ Stand neu');
    expect(l.calls[0]!.code).toContain('bh={');
  });

  it('meldet Fehler, unveränderte Dokumente und einen nicht nutzbaren Editor', async () => {
    const out = async (answer: { result: unknown; bytes?: Uint8Array } | null) => agentRun(await folder(), script(), live(async () => answer).service);
    expect(await out({ result: '{"ok":null}' })).toContain('nichts geändert');
    const failed = await out({ result: '{"error":"kaputt"}', bytes: await word('Stand halb') });
    expect(failed).toContain('Fehler im Skript: kaputt');
    expect(failed).toContain('steht schon im Dokument');
    expect(await out(null)).toContain('konnte a.docx nicht öffnen');
  });

  it('behauptet nichts, wenn der Editor keine neue Fassung liefert, und hilft bei erfundenen Methoden', async () => {
    const out = async (answer: { result: unknown; bytes?: Uint8Array; unsaved?: boolean }) => agentRun(await folder(), script(), live(async () => answer).service);
    const late = await out({ result: '{"ok":null}', unsaved: true });
    expect(late).toContain('noch nicht in der Datei');
    expect(late).not.toContain('nichts geändert');
    expect(await out({ result: '{"error":"s.SetTitle is not a function"}' })).toContain('bh.methods');
    expect(await out({ result: '{"error":"d.GetElementCount is not a function","near":["GetElementsCount"]}' })).toContain('ähnliche: GetElementsCount');
  });

  it('ist nur mit Editor und nicht in Teilaufgaben verfügbar', () => {
    const enabled = (OfficeScriptTool as Tool).isEnabled!;
    const profile = profileFor('testmodell');
    const liveOffice = live(async () => null).service;
    expect(enabled({ services: { liveOffice }, profile, isSubagent: false })).toBe(true);
    expect(enabled({ services: { liveOffice }, profile, isSubagent: true })).toBe(false);
    expect(enabled({ services: {}, profile, isSubagent: false })).toBe(false);
  });
});

describe('Platz auf Folien', () => {
  const CM = 360000;
  const par = (text: string, pt: number) => { const q = { size: pt, GetElementsCount: () => 1, GetElement: () => ({ GetTextPr: () => ({ GetFontSize: () => q.size * 2 }) }), GetText: () => text, SetFontSize: (z: number) => { q.size = z / 2; } }; return q; };
  const body = (lines: string[], pt: number, h: number) => {
    const ps = lines.map((l) => par(l, pt));
    const d = { ps, h, GetPosX: () => 4 * CM, GetPosY: () => 4 * CM, GetWidth: () => 28 * CM, GetHeight: () => d.h * CM, GetPlaceholder: () => ({}), GetDocContent: () => ({ GetText: () => lines.join('\r\n'), GetAllParagraphs: () => ps }), SetSize: (_w: number, n: number) => { d.h = n / CM; } };
    return d;
  };
  const room = (d: ReturnType<typeof body>, f: object) => {
    const Api = { d } as Record<string, unknown>;
    const r = evaluate(wrapScript(`bh._room({ GetAllDrawings: function () { return [Api.d]; } }, ${JSON.stringify(f)}); return 1;`, 'pptx', { helpers: true }), Api);
    expect(JSON.parse(r)).toEqual({ ok: 1 });
    return d;
  };
  const LONG = Array.from({ length: 4 }, () => 'Ein Stichpunkt mit einigem Text, der über zwei Zeilen läuft und Platz braucht');

  it('macht das Textfeld kürzer und die Schrift nur dann kleiner, wenn es nötig ist', () => {
    const full = room(body(LONG, 32, 12.5), { x: 20, y: 15, w: 12, h: 2 });
    expect(full.h).toBeCloseTo(10.7, 1);
    expect(full.ps[0]!.size).toBeLessThan(32);
    expect(full.ps[0]!.size).toBeGreaterThanOrEqual(14);
    const short = room(body(['Kurz', 'Auch kurz'], 24, 12.5), { x: 20, y: 15, w: 12, h: 2 });
    expect([Math.round(short.h * 10) / 10, short.ps[0]!.size]).toEqual([10.7, 24]);
  });

  it('lässt Kästen neben, unter oder mitten im Text in Ruhe', () => {
    for (const f of [{ x: 33, y: 15, w: 1, h: 1 }, { x: 20, y: 17, w: 12, h: 1 }, { x: 20, y: 6, w: 12, h: 2 }]) expect(room(body(LONG, 32, 12.5), f)).toMatchObject({ h: 12.5, ps: [{ size: 32 }, {}, {}, {}] });
  });

  it('schiebt Text unter eine Fläche, aus der er herausragt, auch zur Seite; ganz darin bleibt er', () => {
    const card = { GetFill: () => ({ ToJSON: () => ({ type: 'solid' }) }), GetPosX: () => 5 * CM, GetPosY: () => 5 * CM, GetWidth: () => 8 * CM, GetHeight: () => 10 * CM };
    const y = (f: object) => JSON.parse(evaluate(wrapScript(`return bh._clear({ GetAllDrawings: function () { return [Api.card]; } }, ${JSON.stringify(f)}, 19);`, 'pptx', { helpers: true }), { card })).ok;
    const text = 'Mira Voss, Telefon 0431';
    expect(y({ x: 1, y: 12, w: 12, h: 1, pt: 14, text })).toBeCloseTo(15.2, 1);
    expect(y({ x: 5.5, y: 14.5, w: 7, h: 1.2, pt: 14, text })).toBeCloseTo(15.2, 1);
    expect(y({ x: 5.5, y: 12, w: 7, h: 1, pt: 14, text })).toBe(12);
    expect(y({ x: 14, y: 12, w: 7, h: 1, pt: 14, text })).toBe(12);
  });
});
