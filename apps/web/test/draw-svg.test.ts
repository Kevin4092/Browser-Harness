import { describe, expect, it } from 'vitest';
import { emptyEdges } from '../src/state/draw-svg';

/** 10×10 Punkte, gefüllt von (x0, y0) bis ausschließlich (x1, y1) */
function picture(ground: number[], x0: number, y0: number, x1: number, y1: number): Uint8ClampedArray {
  const px = new Uint8ClampedArray(400);
  for (let i = 0; i < 100; i++) px.set(i % 10 >= x0 && i % 10 < x1 && Math.floor(i / 10) >= y0 && Math.floor(i / 10) < y1 ? [200, 0, 0, 255] : ground, i * 4);
  return px;
}

describe('Leere Ränder einer Zeichnung', () => {
  it('misst sie auf durchsichtigem und farbigem Grund', () => {
    for (const ground of [[0, 0, 0, 0], [255, 255, 255, 255]]) {
      const e = emptyEdges(picture(ground, 1, 1, 9, 5), 10, 10);
      expect([e.top, e.right, e.bottom, e.left].map((n) => Math.round(n * 10))).toEqual([1, 1, 5, 1]);
    }
  });

  it('meldet nichts bei ganz leerem oder ganz gefülltem Bild', () => {
    const none = { top: 0, right: 0, bottom: 0, left: 0 };
    expect(emptyEdges(picture([0, 0, 0, 0], 0, 0, 0, 0), 10, 10)).toEqual(none);
    expect(emptyEdges(picture([0, 0, 0, 0], 0, 0, 10, 10), 10, 10)).toEqual(none);
  });
});
