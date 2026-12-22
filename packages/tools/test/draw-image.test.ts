import { describe, expect, it, vi } from 'vitest';
import { DrawImageTool, prepareSvg } from '../src/draw-image.js';

const BOX = (inner: string, attrs = 'viewBox="0 0 1600 900"') => `<svg ${attrs}>${inner}</svg>`;

describe('prepareSvg', () => {
  it('ergänzt xmlns, Größe und Hausschrift, entfernt Zäune und maskiert &', () => {
    const r = prepareSvg('```svg\n' + BOX('<text x="1" y="2">Müller & Söhne &lt;3 &auml;</text>') + '\n```');
    expect(r.svg).toMatch(/^<svg [^>]*xmlns="http:\/\/www\.w3\.org\/2000\/svg"/);
    expect(r.svg).toContain('font-family="Montserrat, sans-serif"');
    expect(r.svg).toContain('>Müller &amp; Söhne &lt;3 ä</text>');
    expect(r.svg.endsWith('</svg>')).toBe(true);
    expect([r.width, r.height, r.removed]).toEqual([1600, 900, []]);
  });

  it('entfernt Skripte, Ereignisse und externe Verweise, behält lokale', () => {
    const r = prepareSvg(
      BOX(
        `<script>alert(1)</script><foreignObject><p>x</p></foreignObject>
        <rect onload="x()" fill="url(#g)" style="stroke:url('//evil.test/a')"/>
        <image href="&#104;ttp://evil.test/a.png"/><image xlink:href="file:///etc/x"/>
        <image href="data:image/png;base64,AAAA"/><use href="#g"/><a href="//evil.test"><set attributeName="href" to="http://evil.test"/></a>
        <style>@import url(http://evil.test/c.css); rect{fill:URL( "http://evil.test/p" )}</style>`,
      ),
    );
    expect(r.svg).not.toMatch(/evil|script|foreignObject|onload|file:|@import/i);
    expect(r.svg).toContain('url(#g)');
    expect(r.svg).toContain('data:image/png;base64,AAAA');
    expect(r.svg).toContain('<use href="#g"/>');
    expect(r.removed).toEqual(expect.arrayContaining(['<script>', '<foreignObject>', 'Ereignis-Attribute', 'externe Verweise', '@import']));
  });

  it('rechnet die Größe aus viewBox bzw. width/height und begrenzt sie', () => {
    expect(prepareSvg(BOX('', 'viewBox="0,0,200,100"'), 800)).toMatchObject({ width: 800, height: 400 });
    expect(prepareSvg(BOX('', 'width="300px" height="100"'), 900).svg).toContain('viewBox="0 0 300 100"');
    expect(prepareSvg(BOX(''), 9000).width).toBe(4000);
    expect(prepareSvg(BOX('', 'viewBox="0 0 10 1000"'))).toMatchObject({ width: 40, height: 4000 });
  });

  it('meldet Fehler verständlich', () => {
    expect(() => prepareSvg('Hier das Bild')).toThrow('Kein <svg>');
    expect(() => prepareSvg(BOX('', 'width="100%"'))).toThrow('keine Größe');
    expect(() => prepareSvg(BOX('\n<g><rect></g>'))).toThrow(/Zeile 2.*passt nicht/);
    expect(() => prepareSvg(BOX('<rect fill=red/>'))).toThrow(/kein gültiges XML \(Zeile 1, Spalte \d+\)/);
    expect(() => prepareSvg(BOX('<rect fill="a" fill="b"/>'))).toThrow('doppelt');
    expect(() => prepareSvg('<svg viewBox="0 0 1 1"><g>')).toThrow('nicht geschlossen');
  });
});

describe('DrawImage', () => {
  const ctx = (vision: boolean) => {
    const write = vi.fn(async () => {});
    const drawSvg = vi.fn(async () => ({ png: new Uint8Array(2048), preview: 'data:image/png;base64,AA', width: 1600, height: 900 }));
    return { write, drawSvg, ctx: { fs: { stat: async () => null }, workspace: { write }, services: { drawSvg }, profile: { vision }, signal: new AbortController().signal } as any };
  };
  const input = { path: 'bilder/ablauf.png', svg: BOX('<script/><rect/>'), background: 'transparent' };

  it('schreibt das PNG und zeigt es dem Modell', async () => {
    const t = ctx(true);
    const r = await DrawImageTool.run(input, t.ctx);
    expect(t.write).toHaveBeenCalledWith('bilder/ablauf.png', expect.any(Uint8Array));
    expect(t.drawSvg).toHaveBeenCalledWith(expect.not.stringContaining('script'), expect.objectContaining({ width: 1600, background: undefined }));
    expect(r.content).toContain('bilder/ablauf.png erstellt (1600 × 900 px, 2,0 KB)');
    expect(r.content).toContain('entfernt: <script>');
    expect(r.images).toEqual(['data:image/png;base64,AA']);
    expect(r.display).toEqual({ type: 'images', images: ['data:image/png;base64,AA'] });
  });

  it('schickt ohne Bildverständnis kein Bild und meldet Fehler beim Zeichnen', async () => {
    const t = ctx(false);
    expect((await DrawImageTool.run(input, t.ctx)).images).toBeUndefined();
    t.drawSvg.mockResolvedValueOnce({ png: new Uint8Array(1), preview: '', width: 1600, height: 620, empty: { top: 0.05, right: 0.02, bottom: 0.45, left: 0.02 } } as never);
    expect((await DrawImageTool.run(input, t.ctx)).content).toContain('unten 45 %');
    t.drawSvg.mockRejectedValueOnce(new Error('kaputt'));
    expect(await DrawImageTool.run(input, t.ctx)).toMatchObject({ isError: true });
  });

  it('prüft Eingaben und ist nur mit Dienst da', async () => {
    expect(await DrawImageTool.validate!({ path: 'a.jpg', svg: BOX('') }, {} as any)).toContain('.png');
    expect(await DrawImageTool.validate!({ path: 'a.png', svg: BOX(''), background: 'url(x)' }, {} as any)).toContain('Farbe');
    expect(await DrawImageTool.validate!({ path: 'a.png', svg: '<p/>' }, {} as any)).toContain('Kein <svg>');
    expect(await DrawImageTool.validate!({ path: 'a.png', svg: BOX(''), background: '#fff' }, {} as any)).toBeNull();
    expect(DrawImageTool.isEnabled!({ services: {} } as any)).toBe(false);
  });
});
