/** Echte Office-Diagramme (DrawingML) für PowerPoint und Excel: in Farbe und Schrift des Designs, Zahlen bleiben bearbeitbar. */
import type { ChartSpec } from '@bh/agent-core';
import { colLetter, escapeXml } from './util.js';

const NS = 'xmlns:c="http://schemas.openxmlformats.org/drawingml/2006/chart" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';

export interface ChartPlace {
  /** Blatt mit den Zahlen: Kategorien in einer Spalte, je Reihe eine weitere, Überschriften darüber */
  sheet: string;
  /** Zeile der Überschriften (oder direkt über dem Datenbereich) und Spalte der Kategorien, ab 0 */
  row: number;
  col: number;
  /** Spalten der Reihen, falls sie nicht direkt rechts daneben liegen */
  valueCols?: number[];
  /** Abweichende Zeile der Reihenüberschriften, z. B. bei Teilbereichen innerhalb einer Tabelle */
  nameRow?: number;
}
export interface ChartStyle {
  /** Schriftgröße in pt */
  size: number;
  /** Farben der Reihen: Designfarben (accent1) oder RRGGBB */
  colors: string[];
  /** dunkler Hintergrund */
  dark?: boolean;
  text: string;
  muted: string;
  /** Schrift auf den Farben (Ring- und Kreisstücke) */
  inks?: string[];
  /** Breite des Diagramms in cm: Beschriftungen, die nebeneinander nicht passen, werden kleiner oder weichen der Achse */
  width?: number;
  /** Verknüpfung zur eingebetteten Tabelle (nur PowerPoint) */
  data?: string;
}

const color = (c: string) => (/^[0-9a-f]{6}$/i.test(c) ? `<a:srgbClr val="${c}"/>` : `<a:schemeClr val="${c}"/>`);
const fill = (c: string) => `<a:solidFill>${color(c)}</a:solidFill>`;
const textPr = (size: number, c: string, bold = false, rot = '') => `<c:txPr><a:bodyPr${rot}/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round(size * 100)}" b="${bold ? 1 : 0}">${fill(c)}<a:latin typeface="+mn-lt"/></a:defRPr></a:pPr><a:endParaRPr lang="de-DE"/></a:p></c:txPr>`;

/** Zahlenformat: Tausenderpunkte, Nachkommastellen nur, wenn es welche gibt, dahinter die Einheit */
export function numberFormat(values: number[], unit = ''): string {
  const u = unit.trim().replace(/["\\]/g, '');
  const most = Math.min(2, Math.max(0, ...values.map((v) => (String(v).split('.')[1] ?? '').length)));
  // Beträge ganz oder mit zwei Stellen: 980,50 € statt 980,5 €
  const digits = most === 1 && /^(€|\$|£|EUR|USD|CHF|Euro)$/i.test(u) ? 2 : most;
  return `#,##0${digits ? `.${'0'.repeat(digits)}` : ''}${u ? `"\u00a0${u}"` : ''}`;
}

/** Prüft die Angaben und macht aus Zahlen in Textform („1.234,5“) Zahlen */
export function cleanChart(c: ChartSpec): ChartSpec {
  const num = (v: unknown): number => {
    if (typeof v === 'number') return v;
    const s = String(v ?? '').replace(/[^\d.,-]/g, '');
    return Number(/,\d{1,2}$/.test(s) || (s.includes(',') && s.includes('.')) ? s.replace(/\./g, '').replace(',', '.') : s.replace(',', '.'));
  };
  const categories = (c.categories ?? []).map(String);
  // Kleinere Modelle geben auch {"Umsatz": [1, 2]} oder eine einfache Zahlenliste an
  const raw = c.series as unknown;
  const list: { name?: string; values: unknown[] }[] = Array.isArray(raw)
    ? raw.length && raw.every((x) => typeof x !== 'object') ? [{ name: c.title, values: raw }] : (raw as { name?: string; values?: unknown[]; data?: unknown[] }[]).map((s) => ({ name: s.name, values: s.values ?? s.data ?? [] }))
    : Object.entries((raw ?? {}) as Record<string, unknown[]>).map(([name, values]) => ({ name, values }));
  if (!categories.length || !list.length) throw new Error('Das Diagramm braucht categories und series, z. B. {"type": "column", "categories": ["2024", "2025"], "series": [{"name": "Umsatz", "values": [120, 140]}]}.');
  const series = list.map((s, i) => {
    const values = s.values.map(num);
    if (values.length !== categories.length) throw new Error(`Diagramm: „${s.name ?? `Reihe ${i + 1}`}“ hat ${values.length} Werte, es gibt aber ${categories.length} Kategorien.`);
    if (values.some((v) => !Number.isFinite(v))) throw new Error(`Diagramm: „${s.name ?? `Reihe ${i + 1}`}“ enthält Werte, die keine Zahlen sind.`);
    return { name: s.name || c.title || `Reihe ${i + 1}`, values };
  });
  const type = ({ bar: 'bar', balken: 'bar', column: 'column', säulen: 'column', line: 'line', linie: 'line', area: 'area', pie: 'pie', kreis: 'pie', doughnut: 'doughnut', donut: 'doughnut', ring: 'doughnut' } as Record<string, ChartSpec['type']>)[String(c.type ?? 'column').toLowerCase()] ?? 'column';
  return { ...c, type, categories, series: type === 'pie' || type === 'doughnut' ? series.slice(0, 1) : series };
}

/** Größte Schrift, mit der die Werte über benachbarten Säulen nicht ineinanderlaufen; 0, wenn keine lesbare passt */
function labelSize(c: ChartSpec, width: number, size: number): number {
  const digits = /\.(0+)/.exec(numberFormat(c.series.flatMap((s) => s.values), c.unit))?.[1]!.length ?? 0;
  const longest = Math.max(...c.series.flatMap((s) => s.values.map((v) => v.toLocaleString('de-DE', { minimumFractionDigits: digits, maximumFractionDigits: digits }).length + (c.unit ? c.unit.trim().length + 1 : 0))));
  const room = ((width / 2.54) * 72 * 0.95) / (c.categories.length * (c.series.length + 0.6));
  const best = Math.floor((room / (longest * 0.56)) * 2) / 2;
  return best >= size ? size : best >= Math.max(7.5, size * 0.6) ? best : 0;
}

export function chartXml(input: ChartSpec, at: ChartPlace, style: ChartStyle): string {
  const c = cleanChart(input);
  // Lange Einheiten („Cent/kWh“) stehen einmal über dem Diagramm statt an jedem Wert
  const unit = (c.unit ?? '').trim();
  if (unit.length > 6) Object.assign(c, { unit: undefined, title: c.title ? (c.title.includes(unit) ? c.title : `${c.title} (${unit})`) : unit });
  const { size, colors, text, muted } = style;
  const n = c.categories.length;
  const round = c.type === 'pie' || c.type === 'doughnut';
  const lines = c.type === 'line' || c.type === 'area';
  const format = escapeXml(numberFormat(c.series.flatMap((s) => s.values), c.unit));
  const sheet = `'${at.sheet.replace(/'/g, "''")}'`;
  const range = (col: number, from: number, to = from) => escapeXml(`${sheet}!$${colLetter(col)}$${from + 1}${to === from ? '' : `:$${colLetter(col)}$${to + 1}`}`);
  const cat = `<c:cat><c:strRef><c:f>${range(at.col, at.row + 1, at.row + n)}</c:f><c:strCache><c:ptCount val="${n}"/>${c.categories.map((v, i) => `<c:pt idx="${i}"><c:v>${escapeXml(v)}</c:v></c:pt>`).join('')}</c:strCache></c:strRef></c:cat>`;
  // Werte an den Balken statt einer Achse zum Ablesen, solange es übersichtlich bleibt
  const fits = c.type === 'column' && style.width ? labelSize(c, style.width, size) : size;
  const labels = round || (!c.stacked && !!fits && (lines ? c.series.length === 1 && n <= 8 : n * c.series.length <= 14));
  const shows = `<c:showLegendKey val="0"/><c:showVal val="${round && !c.unit ? 0 : 1}"/><c:showCatName val="0"/><c:showSerName val="0"/><c:showPercent val="${round && !c.unit ? 1 : 0}"/><c:showBubbleSize val="0"/>`;
  const plain = `<c:numFmt formatCode="${round && !c.unit ? '0%' : format}" sourceLinked="0"/><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>`;
  const label = (ink: string, pos: string) =>
    `<c:dLbls>${round ? c.categories.map((_, k) => `<c:dLbl><c:idx val="${k}"/>${plain}${textPr(size, style.inks?.[k % colors.length] ?? 'FFFFFF', true)}${shows}</c:dLbl>`).join('') : ''}${plain}${textPr(fits, ink, true)}${pos ? `<c:dLblPos val="${pos}"/>` : ''}${shows}${round ? '<c:showLeaderLines val="0"/>' : ''}</c:dLbls>`;
  // Auf dunklem Grund verschwänden durchscheinende Farben, dort treten die übrigen Werte grau zurück
  const faded = (v: string) => color(v).replace('/>', `><a:alpha val="${style.dark ? 45_000 : 38_000}"/></${/^[0-9a-f]{6}$/i.test(v) ? 'a:srgbClr' : 'a:schemeClr'}>`);
  const highlight = c.highlight === undefined ? -1 : c.categories.indexOf(String(c.highlight));

  const series = c.series.map((s, i) => {
    const own = colors[i % colors.length]!;
    const points = round
      ? c.categories.map((_, k) => `<c:dPt><c:idx val="${k}"/><c:bubble3D val="0"/><c:spPr>${fill(colors[k % colors.length]!)}<a:ln w="19050">${fill('bg1')}</a:ln></c:spPr></c:dPt>`).join('')
      : highlight >= 0 && c.series.length === 1 && !lines
        ? c.categories.map((_, k) => (k === highlight ? '' : `<c:dPt><c:idx val="${k}"/><c:invertIfNegative val="0"/><c:bubble3D val="0"/><c:spPr><a:solidFill>${faded(style.dark ? text : own)}</a:solidFill></c:spPr></c:dPt>`)).join('')
        : '';
    const look = c.type === 'line'
      ? `<c:spPr><a:ln w="38100" cap="rnd">${fill(own)}<a:round/></a:ln></c:spPr><c:marker><c:symbol val="circle"/><c:size val="8"/><c:spPr>${fill(own)}<a:ln w="9525">${fill('bg1')}</a:ln></c:spPr></c:marker>`
      : round ? '' : `<c:spPr>${fill(own)}</c:spPr>${c.type === 'area' ? '' : '<c:invertIfNegative val="0"/>'}`;
    const vals = range((at.valueCols ?? [])[i] ?? at.col + 1 + i, at.row + 1, at.row + n);
    const name = range((at.valueCols ?? [])[i] ?? at.col + 1 + i, at.nameRow ?? at.row);
    return `<c:ser><c:idx val="${i}"/><c:order val="${i}"/><c:tx><c:strRef><c:f>${name}</c:f><c:strCache><c:ptCount val="1"/><c:pt idx="0"><c:v>${escapeXml(s.name)}</c:v></c:pt></c:strCache></c:strRef></c:tx>${look}${points}${labels ? label(text, round ? '' : lines ? (c.type === 'line' ? 't' : '') : 'outEnd') : ''}${cat}<c:val><c:numRef><c:f>${vals}</c:f><c:numCache><c:formatCode>${format}</c:formatCode><c:ptCount val="${n}"/>${s.values.map((v, k) => `<c:pt idx="${k}"><c:v>${v}</c:v></c:pt>`).join('')}</c:numCache></c:numRef></c:val>${c.type === 'line' ? '<c:smooth val="0"/>' : ''}</c:ser>`;
  }).join('');

  const axes = '<c:axId val="111111111"/><c:axId val="222222222"/>';
  const grouping = c.stacked ? 'stacked' : 'clustered';
  const plot =
    c.type === 'pie' ? `<c:pieChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/></c:pieChart>`
    : c.type === 'doughnut' ? `<c:doughnutChart><c:varyColors val="1"/>${series}<c:firstSliceAng val="0"/><c:holeSize val="50"/></c:doughnutChart>`
    : c.type === 'line' ? `<c:lineChart><c:grouping val="standard"/><c:varyColors val="0"/>${series}<c:marker val="1"/>${axes}</c:lineChart>`
    : c.type === 'area' ? `<c:areaChart><c:grouping val="${c.stacked ? 'stacked' : 'standard'}"/><c:varyColors val="0"/>${series}${axes}</c:areaChart>`
    : `<c:barChart><c:barDir val="${c.type === 'bar' ? 'bar' : 'col'}"/><c:grouping val="${grouping}"/><c:varyColors val="0"/>${series}<c:gapWidth val="${c.series.length > 1 ? 60 : 55}"/>${c.stacked ? '<c:overlap val="100"/>' : c.series.length > 1 ? '<c:overlap val="-8"/>' : ''}${axes}</c:barChart>`;
  const line = `<a:ln w="9525">${fill(muted).replace(/\/><\/a:solidFill>$/, `><a:alpha val="35000"/></${/^[0-9a-f]{6}$/i.test(muted) ? 'a:srgbClr' : 'a:schemeClr'}></a:solidFill>`)}</a:ln>`;
  const bar = c.type === 'bar';
  const axisXml = round ? '' : `<c:catAx><c:axId val="111111111"/><c:scaling><c:orientation val="${bar ? 'maxMin' : 'minMax'}"/></c:scaling><c:delete val="0"/><c:axPos val="${bar ? 'l' : 'b'}"/><c:numFmt formatCode="General" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="low"/><c:spPr>${line}</c:spPr>${textPr(size, text)}<c:crossAx val="222222222"/><c:crosses val="autoZero"/><c:auto val="1"/><c:lblAlgn val="ctr"/><c:lblOffset val="100"/><c:noMultiLvlLbl val="0"/></c:catAx><c:valAx><c:axId val="222222222"/><c:scaling><c:orientation val="minMax"/>${c.series.every((s) => s.values.every((v) => v >= 0)) ? '<c:min val="0"/>' : ''}</c:scaling><c:delete val="${labels ? 1 : 0}"/><c:axPos val="${bar ? 't' : 'l'}"/>${labels ? '' : `<c:majorGridlines><c:spPr>${line}</c:spPr></c:majorGridlines>`}<c:numFmt formatCode="${format}" sourceLinked="0"/><c:majorTickMark val="none"/><c:minorTickMark val="none"/><c:tickLblPos val="nextTo"/><c:spPr><a:ln><a:noFill/></a:ln></c:spPr>${textPr(size - 2, muted)}<c:crossAx val="111111111"/><c:crosses val="autoZero"/><c:crossBetween val="between"/></c:valAx>`;
  const title = c.title
    ? `<c:title><c:tx><c:rich><a:bodyPr/><a:lstStyle/><a:p><a:pPr><a:defRPr sz="${Math.round((size + 2) * 100)}" b="1">${fill(text)}</a:defRPr></a:pPr><a:r><a:rPr lang="de-DE" sz="${Math.round((size + 2) * 100)}" b="1">${fill(text)}<a:latin typeface="+mn-lt"/></a:rPr><a:t>${escapeXml(c.title)}</a:t></a:r></a:p></c:rich></c:tx><c:overlay val="0"/></c:title><c:autoTitleDeleted val="0"/>`
    : '<c:autoTitleDeleted val="1"/>';
  const legend = round || c.series.length > 1 ? `<c:legend><c:legendPos val="${round ? 'r' : 'b'}"/><c:overlay val="0"/>${textPr(size, text)}</c:legend>` : '';
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<c:chartSpace ${NS}><c:date1904 val="0"/><c:roundedCorners val="0"/><c:chart>${title}<c:plotArea><c:layout/>${plot}${axisXml}<c:spPr><a:noFill/></c:spPr></c:plotArea>${legend}<c:plotVisOnly val="1"/><c:dispBlanksAs val="gap"/></c:chart><c:spPr><a:noFill/><a:ln><a:noFill/></a:ln></c:spPr>${textPr(size, text)}${style.data ? `<c:externalData r:id="${style.data}"><c:autoUpdate val="0"/></c:externalData>` : ''}</c:chartSpace>`;
}
