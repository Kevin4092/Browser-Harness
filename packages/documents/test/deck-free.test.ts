import type { SlideSpec } from '@bh/agent-core';
import JSZip from 'jszip';
import { describe, expect, it } from 'vitest';
import { arrange, type Edge, type Node } from '../src/deck-arrange.js';
import { createDocumentService } from '../src/index.js';

const docs = createDocumentService();
const F = (from: string, to: string, text?: string, more = {}) => ({ from, to, text, ...more });

async function build(slide: Partial<SlideSpec>) {
  const r = await docs.createDeck!({ format: 'pptx', slides: [{ title: 'Folie', layout: 'free', ...slide } as SlideSpec] });
  const xml = await (await JSZip.loadAsync(r.bytes)).file('ppt/slides/slide1.xml')!.async('string');
  const view = (await docs.viewOffice!(r.bytes, 'pptx')) as { slides: { shapes: { id: string; x: number; y: number; w: number; h: number; line?: { points?: [number, number][]; dashed?: boolean }; text?: { paragraphs: { runs: { text: string }[] }[] } }[] }[] };
  const shapes = view.slides[0]!.shapes;
  const box = (text: string) => shapes.find((s) => s.text?.paragraphs[0]?.runs.map((x) => x.text).join('') === text)!;
  /** Verlauf aller Verbinder auf der Folie */
  const lines = shapes.filter((s) => s.line?.points).map((s) => s.line!.points!.map(([x, y]) => [s.x + x, s.y + y] as [number, number]));
  return { ...r, xml, shapes, box, lines, problems: await docs.checkDeck!(r.bytes) };
}

/** Geht ein Stück der Linie durch den Kasten? */
const through = (line: [number, number][], b: { x: number; y: number; w: number; h: number }) =>
  line.slice(1).some((q, i) => {
    const p = line[i]!;
    return Math.max(p[0], q[0]) > b.x + 3 && Math.min(p[0], q[0]) < b.x + b.w - 3 && Math.max(p[1], q[1]) > b.y + 3 && Math.min(p[1], q[1]) < b.y + b.h - 3;
  });

describe('Freie Folie', () => {
  it('verbindet Elemente mit echten Verbindern, die an den Formen hängen', async () => {
    const r = await build({ elements: [{ id: 'a', x: 0, y: 0, w: 200, h: 80, text: 'Eins' }, { id: 'b', x: 500, y: 200, w: 200, h: 80, text: 'Zwei' }], connect: [F('a', 'b', 'HTTPS', { dashed: true })] });
    expect(r.warnings).toEqual([]);
    expect(r.xml).toMatch(/<p:cxnSp>.*<a:stCxn id="(\d+)" idx="\d"\/><a:endCxn id="(\d+)" idx="\d"\/>/);
    const [, from, to] = /<a:stCxn id="(\d+)" idx="\d"\/><a:endCxn id="(\d+)"/.exec(r.xml)!;
    expect([from, to]).toEqual([r.box('Eins').id, r.box('Zwei').id]);
    const [line] = r.lines;
    const [a, b] = [r.box('Eins'), r.box('Zwei')];
    // Anfang und Ende liegen auf dem Rand der beiden Kästen
    const onEdge = ([x, y]: [number, number], s: typeof a) => x >= s.x - 2 && x <= s.x + s.w + 2 && y >= s.y - 2 && y <= s.y + s.h + 2 && !through([[x, y], [x, y]], s);
    expect(onEdge(line![0]!, a) && onEdge(line!.at(-1)!, b)).toBe(true);
    expect(r.xml).toContain('prstDash val="dash"');
    expect(r.box('HTTPS')).toBeTruthy();
  });

  it('führt Linien um andere Elemente herum', async () => {
    const r = await build({ elements: [{ id: 'a', x: 0, y: 150, w: 180, h: 80, text: 'Eins' }, { id: 'm', x: 400, y: 150, w: 180, h: 80, text: 'Mitte' }, { id: 'b', x: 800, y: 150, w: 180, h: 80, text: 'Zwei' }], connect: [F('a', 'b')] });
    expect(r.warnings).toEqual([]);
    expect(through(r.lines[0]!, r.box('Mitte'))).toBe(false);
  });

  it('macht umschließende Elemente zum Bereich hinter den anderen', async () => {
    const r = await build({ elements: [{ id: 's', x: 40, y: 70, w: 200, h: 80, text: 'Server' }, { x: 0, y: 0, w: 300, h: 200, text: 'Internes Netz' }] });
    expect(r.warnings).toEqual([]);
    expect(r.problems).toEqual([]);
    expect(r.xml.indexOf('Internes Netz')).toBeLessThan(r.xml.indexOf('Server'));
  });

  it('ordnet ein Organigramm ohne Koordinaten an, auch mit vielen Teams', async () => {
    const teams = { Netze: ['Strom', 'Gas', 'Wasser'], Vertrieb: ['Privatkunden', 'Geschäftskunden'], IT: ['Betrieb', 'Informationssicherheit'], Verwaltung: ['Personal', 'Finanzen'] };
    const heads = Object.keys(teams);
    const all = Object.values(teams).flat();
    const r = await build({
      full: true,
      elements: ['Leitung', 'Datenschutz', ...heads, ...all].map((t) => ({ id: t, text: t })),
      connect: [...heads.map((h) => F('Leitung', h)), F('Leitung', 'Datenschutz', undefined, { dashed: true }), ...Object.entries(teams).flatMap(([h, t]) => t.map((x) => F(h, x)))],
    });
    expect(r.warnings).toEqual([]);
    expect(r.problems).toEqual([]);
    // Titel bleibt, Leitungen auf einer Höhe, Teams darunter, Stabsstelle neben der Leitung
    expect(r.box('Folie')).toBeTruthy();
    expect(new Set(heads.map((h) => r.box(h).y)).size).toBe(1);
    for (const [h, t] of Object.entries(teams)) for (const x of t) expect(r.box(x).y).toBeGreaterThan(r.box(h).y + r.box(h).h);
    expect(r.box('Datenschutz').x).toBeGreaterThan(r.box('Leitung').x + r.box('Leitung').w);
    for (const l of r.lines) for (const x of all) if (through(l, r.box(x))) throw new Error(`Linie durch ${x}`);
  });

  it('bricht lange Abläufe um und führt Rückwege außen herum', async () => {
    const ids = ['Meldung', 'Bewertung', 'Kritisch?', 'Krisenstab', 'Ticket', 'Beheben', 'Behoben?', 'Bericht'];
    const r = await build({
      elements: ids.map((t) => ({ id: t, text: t, ...(t.endsWith('?') ? { shape: 'diamond' as const } : {}) })),
      connect: [F('Meldung', 'Bewertung'), F('Bewertung', 'Kritisch?'), F('Kritisch?', 'Krisenstab', 'ja'), F('Kritisch?', 'Ticket', 'nein'), F('Krisenstab', 'Beheben'), F('Ticket', 'Beheben'), F('Beheben', 'Behoben?'), F('Behoben?', 'Beheben', 'nein'), F('Behoben?', 'Bericht', 'ja')],
    });
    expect(r.warnings).toEqual([]);
    expect(r.problems).toEqual([]);
    expect(r.lines).toHaveLength(9);
    for (const l of r.lines) for (const x of ids.filter((i) => !i.endsWith('?'))) if (through(l, r.box(x))) throw new Error(`Linie durch ${x}`);
  });

  it('vergrößert zu kleine Kästen, wo Platz ist, und nennt sonst die nötige Größe', async () => {
    const grown = await build({ elements: [{ x: 0, y: 0, w: 60, h: 60, text: 'Datenschutzbeauftragter' }, { x: 700, y: 0, w: 200, h: 60, text: 'Weit weg' }] });
    expect(grown.warnings).toEqual([]);
    expect(grown.problems).toEqual([]);
    const tight = await build({ elements: Array.from({ length: 10 }, (_, i) => ({ x: i * 100, y: 0, w: 98, h: 60, text: 'Datenschutzbeauftragter' })) });
    expect(tight.warnings.join()).toMatch(/Zu wenig Platz für den Text: „Datenschutzbeauftragter“ \(braucht \d+ × \d+\)/);
  });

  it('meldet Unbekanntes, statt es still wegzulassen', async () => {
    const r = await build({ elements: [{ id: 'a', x: 0, y: 0, w: 200, h: 80, text: 'Eins', fill: 'blauviolett', shape: 'stern' as never }, { text: 'Ohne Lage' }], connect: [F('a', 'zz')] });
    expect(r.warnings.join('\n')).toContain('Farbe „blauviolett“');
    expect(r.warnings.join('\n')).toContain('Form „stern“');
    expect(r.warnings.join('\n')).toContain('„zz“ gibt es nicht');
    expect(r.warnings.join('\n')).toContain('„Ohne Lage“ fehlt');
  });

  it('nutzt mit full die ganze Folie ohne Titelzeile', async () => {
    const r = await build({ full: true, elements: [{ shape: 'box', x: 0, y: 0, w: 400, h: 562, fill: 'accent1' }, { shape: 'text', x: 450, y: 200, w: 500, h: 100, text: 'Groß', size: 44 }] });
    expect(r.xml).toContain('showMasterSp="0"');
    expect(r.xml).not.toContain('type="title"');
    expect(r.xml).toContain('sz="4400"');
  });

  it('trennt Ja und Nein an einer Raute', async () => {
    const r = await build({ elements: [{ id: 'k', shape: 'diamond', x: 0, y: 100, w: 240, h: 120, text: 'Behoben?' }, { id: 'u', x: 400, y: 115, w: 200, h: 90, text: 'Weiter' }, { id: 'e', x: 20, y: 330, w: 200, h: 80, text: 'Fertig' }], connect: [F('k', 'u', 'Nein'), F('k', 'e', 'Ja')] });
    expect(r.lines[0]![0]).not.toEqual(r.lines[1]![0]);
  });

  it('legt Beschriftungen neben Kästen, bricht lange um und schreibt gleiche nur einmal', async () => {
    const r = await build({
      elements: [{ id: 'a', x: 0, y: 150, w: 180, h: 90, text: 'Internet' }, { id: 'b', x: 250, y: 150, w: 180, h: 90, text: 'Firewall' }, { id: 'c', x: 620, y: 40, w: 180, h: 80, text: 'Web' }, { id: 'd', x: 620, y: 260, w: 180, h: 80, text: 'Mail' }],
      connect: [F('a', 'b', 'HTTPS / SMTP'), { from: 'b', to: ['c', 'd'], text: 'intern' }],
    });
    expect(r.warnings).toEqual([]);
    const labels = r.shapes.filter((s) => /HTTPS|intern/.test(s.text?.paragraphs[0]?.runs[0]?.text ?? ''));
    expect(labels).toHaveLength(2);
    for (const l of labels) for (const k of ['Internet', 'Firewall', 'Web', 'Mail']) {
      const b = r.box(k);
      const cover = Math.max(0, Math.min(l.x + l.w, b.x + b.w) - Math.max(l.x, b.x)) * Math.max(0, Math.min(l.y + l.h, b.y + b.h) - Math.max(l.y, b.y));
      expect(cover / (l.w * l.h), k).toBeLessThan(0.13);
    }
  });

  it('stellt leicht versetzte Nachbarn gerade', async () => {
    const r = await build({ elements: [{ id: 'a', x: 0, y: 100, w: 200, h: 90, text: 'Eins' }, { id: 'b', x: 500, y: 120, w: 200, h: 90, text: 'Zwei' }], connect: [F('a', 'b')] });
    expect(r.lines[0]).toHaveLength(2);
  });

  it('hält sich an eine Vorlage: Titel an ihrer Stelle, Kopf und Rand frei, lesbar auf Bildern', async () => {
    const base = await JSZip.loadAsync((await docs.createDeck!({ format: 'pptx', slides: [{ title: 'x' }] })).bytes);
    // Vorlage mit Bild als Hintergrund; ihr Farbschema sagt „schwarz“, die Schrift ist dunkelbraun
    const master = 'ppt/slideMasters/slideMaster1.xml';
    const xml = (await base.file(master)!.async('string')).replace(/<p:bg>.*?<\/p:bg>/s, '<p:bg><p:bgPr><a:blipFill><a:blip/></a:blipFill><a:effectLst/></p:bgPr></p:bg>').replace(/bg1="lt1" tx1="dk1"/, 'bg1="dk1" tx1="lt1"').replace(/(<p:bodyStyle>.*?<a:lvl1pPr.*?<a:solidFill>)<a:schemeClr val="\w+"\/>/s, '$1<a:srgbClr val="4A2A10"/>');
    base.file(master, xml);
    base.file('ppt/presentation.xml', (await base.file('ppt/presentation.xml')!.async('string')).replace(/<p:sldSz[^>]*>/, '<p:sldSz cx="9144000" cy="6858000"/>'));
    const slide = { title: 'Netz', layout: 'free', full: true, elements: [{ shape: 'text', x: 10, y: 5, w: 500, h: 50, text: 'Netz' }, { id: 'a', x: 0, y: 80, w: 200, h: 90, text: 'Eins' }, { id: 'b', x: 600, y: 80, w: 200, h: 90, text: 'Zwei' }], connect: [F('a', 'b', 'HTTPS')] } as SlideSpec;
    const r = await docs.createDeck!({ format: 'pptx', slides: [slide], template: await base.generateAsync({ type: 'uint8array' }) });
    const zip = await JSZip.loadAsync(r.bytes);
    const out = await zip.file(Object.keys(zip.files).filter((f) => /slides\/slide\d+\.xml$/.test(f)).at(-1)!)!.async('string');
    expect(out).toContain('type="title"');
    expect(out.match(/>Netz</g)).toHaveLength(1);
    expect(out).not.toContain('showMasterSp');
    const label = /<p:sp>(?:(?!<p:sp>).)*?>HTTPS<.*?<\/p:sp>/s.exec(out)![0];
    expect(label).toContain('4A2A10');
    expect(label).not.toContain('val="bg1"');
  });

  const plan = [['net', 'Internet'], ['fw', 'Firewall'], ['dmz', 'DMZ'], ['web', 'Webserver', 'dmz'], ['mail', 'Mailgateway', 'dmz'], ['fw2', 'Innere Firewall'], ['lan', 'Servernetz'], ['app', 'Anwendungsserver', 'lan'], ['db', 'Datenbank', 'lan']] as const;
  const wires = [F('net', 'fw', 'HTTPS'), F('fw', 'web', 'HTTPS'), F('fw', 'mail', 'SMTP'), F('web', 'fw2', 'HTTPS'), F('fw2', 'app', 'HTTPS'), F('app', 'db', 'SQL')];
  type Built = Awaited<ReturnType<typeof build>>;
  const contains = (r: Built, zone: string, text: string) => {
    const [z, b] = [r.box(zone), r.box(text)];
    return b.x > z.x && b.y > z.y + 15 && b.x + b.w < z.x + z.w && b.y + b.h < z.y + z.h;
  };

  it('ordnet Bereiche mit ihrem Inhalt selbst an', async () => {
    const r = await build({ elements: plan.map(([id, text, zone]) => ({ id, text, in: zone })), connect: wires });
    expect([r.warnings, r.problems]).toEqual([[], []]);
    expect(contains(r, 'DMZ', 'Webserver') && contains(r, 'DMZ', 'Mailgateway') && contains(r, 'Servernetz', 'Datenbank')).toBe(true);
    expect(contains(r, 'DMZ', 'Firewall') || contains(r, 'Servernetz', 'Internet')).toBe(false);
    expect(r.lines).toHaveLength(wires.length);
  });

  it('ordnet neu an, wenn die Koordinaten nicht aufgehen', async () => {
    // Hochkant angelegt und viel zu eng, wie es Modelle gern tun
    const at: Record<string, [number, number, number, number]> = { net: [400, 0, 200, 90], fw: [400, 180, 200, 80], dmz: [100, 320, 800, 160], web: [150, 380, 180, 80], mail: [670, 380, 180, 80], fw2: [400, 540, 200, 80], lan: [100, 680, 350, 220], app: [120, 740, 140, 70], db: [280, 740, 140, 70] };
    const r = await build({ elements: plan.map(([id, text]) => ({ id, text: text === 'Datenbank' ? 'Daten-\nbank' : text, x: at[id]![0], y: at[id]![1], w: at[id]![2], h: at[id]![3] })), connect: wires });
    expect([r.warnings, r.problems]).toEqual([[], []]);
    expect(contains(r, 'DMZ', 'Webserver') && contains(r, 'Servernetz', 'Datenbank')).toBe(true);
  });

  it('stellt gleichrangige Standorte neben- oder untereinander, die Cloud dahinter', async () => {
    const site = (id: string, text: string, own: string[]) => [{ id, text }, { id: `fw${id}`, text: `Firewall ${text}`, in: id }, ...own.map((x) => ({ id: x, text: x, in: id }))];
    const r = await build({
      elements: [{ id: 'cloud', text: 'Cloud', shape: 'cloud' }, ...site('hh', 'Hamburg', ['ERP', 'Dateien', 'Arbeitsplätze']), ...site('m', 'München', ['Produktion', 'Lager'])],
      connect: [F('fwhh', 'cloud', 'Internet'), F('fwm', 'cloud', 'Internet'), { ...F('fwhh', 'fwm', 'VPN'), arrow: 'both', dashed: true }, { ...F('hh', 'cloud', 'Backup'), dashed: true }, { ...F('m', 'cloud', 'Backup'), dashed: true }],
    });
    expect([r.warnings, r.problems]).toEqual([[], []]);
    const [a, b, c] = [r.box('Hamburg'), r.box('München'), r.box('Cloud')];
    const beside = Math.abs(a.x - b.x) < 5 || Math.abs(a.y - b.y) < 5;
    // Die Cloud liegt nicht zwischen den Standorten, sondern außerhalb beider
    expect(beside && (c.y > Math.max(a.y, b.y) + 20 || c.y + c.h < Math.min(a.y, b.y) || c.x > Math.max(a.x + a.w, b.x + b.w) || c.x + c.w < Math.min(a.x, b.x))).toBe(true);
  });

  it('macht aus einem Kasten „VPN“ eine Verbindung und fasst gleiche Linien in einen Bereich zusammen', async () => {
    const r = await build({
      elements: [{ id: 'a', text: 'Firewall A' }, { id: 'v', text: 'VPN' }, { id: 'b', text: 'Firewall B' }, { id: 'z', text: 'Standort' }, { id: 'x', text: 'ERP', in: 'z' }, { id: 'y', text: 'Lager', in: 'z' }],
      connect: [F('a', 'v'), F('v', 'b'), F('b', 'x'), F('b', 'y')],
    });
    expect(r.lines).toHaveLength(2);
    expect(r.xml.match(/VPN/g)).toHaveLength(1);
    // Verschiedene Beschriftungen sagen Verschiedenes, da bleibt jede Linie
    const own = await build({ elements: [{ id: 'b', text: 'Firewall' }, { id: 'z', text: 'DMZ' }, { id: 'x', text: 'Proxy', in: 'z' }, { id: 'y', text: 'Mail', in: 'z' }], connect: [F('b', 'x', 'HTTPS'), F('b', 'y', 'SMTP')] });
    expect(own.lines).toHaveLength(2);
  });

  it('setzt nur umbrochene Wörter wieder zusammen', async () => {
    const r = await build({ elements: [{ id: 'a', text: 'Nicht\nrelevant' }, { id: 'b', text: 'Vertrieb\nA. Klein' }], connect: [F('a', 'b')] });
    expect(r.box('Nicht relevant')).toBeTruthy();
    expect(r.box('Vertrieb')).toBeTruthy();
  });

  it('übersteht Bereiche, die sich gegenseitig enthalten', async () => {
    const r = await build({ elements: [{ id: 'a', in: 'b', text: 'A' }, { id: 'b', in: 'a', text: 'B' }, { id: 'c', in: 'c', text: 'C' }], connect: [F('a', 'c')] });
    expect(r.box('C')).toBeTruthy();
  });
});

describe('arrange', () => {
  it('lässt nichts überlappen', () => {
    const edges = (s: string): Edge[] => s.split(' ').map((e) => ({ from: e[0]!, to: e[1]! }));
    for (const [names, links, rows] of [['ABCDEFG', 'AB AC BD CD DE DF EG', 1], ['ABCDEFGHIJ', 'AB BC CD DE EF FG GH HI IJ', 3], ['ABCDEFGHI', 'AB AC AD BE BF CG CH DI', 1], ['ABC', 'AB BC CA', 1], ['ABCDEF', 'AB CD', 1]] as const) {
      const nodes: Node[] = [...names].map((id) => ({ id, w: 4, h: 1.5, x: 0, y: 0 }));
      arrange(nodes, edges(links), { w: 30, h: 13 }, rows);
      for (const [i, a] of nodes.entries()) for (const b of nodes.slice(i + 1)) expect(a.x + a.w <= b.x + 0.01 || b.x + b.w <= a.x + 0.01 || a.y + a.h <= b.y + 0.01 || b.y + b.h <= a.y + 0.01, `${names}: ${a.id} und ${b.id}`).toBe(true);
    }
  });
});
