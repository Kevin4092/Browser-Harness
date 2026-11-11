/// <reference types="office-js" />
import type { PowerPointApi, SlideInfo } from './host.js';

const TEXT_TYPES = new Set(['GeometricShape', 'TextBox', 'Placeholder', 'Callout']);

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export class OfficePowerPoint implements PowerPointApi {
  private async loadSlides(ctx: PowerPoint.RequestContext) {
    const slides = ctx.presentation.slides;
    slides.load('items');
    await ctx.sync();
    const shapeColls = slides.items.map((s) => {
      s.shapes.load('items/name,items/type');
      return s.shapes;
    });
    await ctx.sync();
    const textShapes: { slide: number; shape: PowerPoint.Shape; range: PowerPoint.TextRange }[] = [];
    shapeColls.forEach((c, i) => {
      for (const sh of c.items) {
        if (!TEXT_TYPES.has(String(sh.type))) continue;
        const range = sh.textFrame.textRange;
        range.load('text');
        textShapes.push({ slide: i + 1, shape: sh, range });
      }
    });
    await ctx.sync();
    return { slides, shapeColls, textShapes };
  }

  async slides(): Promise<SlideInfo[]> {
    return PowerPoint.run(async (ctx) => {
      const { slides, textShapes } = await this.loadSlides(ctx);
      return slides.items.map((_, i) => ({
        index: i + 1,
        shapes: textShapes.filter((t) => t.slide === i + 1).map((t) => ({ name: t.shape.name, text: t.range.text })),
      }));
    });
  }

  async addSlide(title: string, bullets: string[]): Promise<number> {
    return PowerPoint.run(async (ctx) => {
      const master = ctx.presentation.slideMasters.getItemAt(0);
      master.layouts.load('items/name,items/id');
      master.load('id');
      await ctx.sync();
      const layouts = master.layouts.items;
      const layout = layouts.find((l) => /title and content|titel und inhalt/i.test(l.name)) ?? layouts[1] ?? layouts[0];
      ctx.presentation.slides.add(layout ? { slideMasterId: master.id, layoutId: layout.id } : undefined);
      await ctx.sync();
      const slides = ctx.presentation.slides;
      slides.load('items');
      await ctx.sync();
      const slide = slides.items[slides.items.length - 1]!;
      slide.shapes.load('items/name,items/type');
      await ctx.sync();
      const shapes = slide.shapes.items.filter((s) => TEXT_TYPES.has(String(s.type)));
      const body = bullets.join('\n');
      if (shapes[0]) shapes[0].textFrame.textRange.text = title;
      else slide.shapes.addTextBox(title, { left: 40, top: 30, width: 640, height: 60 });
      if (body) {
        if (shapes[1]) shapes[1].textFrame.textRange.text = body;
        else slide.shapes.addTextBox(body, { left: 40, top: 110, width: 640, height: 300 });
      }
      await ctx.sync();
      return slides.items.length;
    });
  }

  async replaceText(find: string, replacement: string, opts: { all?: boolean; matchCase?: boolean } = {}): Promise<number> {
    return PowerPoint.run(async (ctx) => {
      const { textShapes } = await this.loadSlides(ctx);
      const re = new RegExp(escapeRe(find), `g${opts.matchCase ? '' : 'i'}`);
      let count = 0;
      for (const t of textShapes) {
        const matches = [...t.range.text.matchAll(re)];
        // von hinten nach vorn, damit die Positionen gültig bleiben
        for (const m of matches.reverse()) {
          if (opts.all === false && count >= 1) break;
          t.range.getSubstring(m.index!, m[0].length).text = replacement;
          count++;
        }
        if (opts.all === false && count >= 1) break;
      }
      await ctx.sync();
      return count;
    });
  }
}
