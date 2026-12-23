import { type CSSProperties, memo, useEffect, useMemo, useRef, useState } from 'react';
import type { OfficeView, ShapeView, SlideView, TextParagraph } from '@bh/agent-core';
import { useNewestMark } from './marks';
import { type OnSelect, quoteForChat } from './OfficePreview';

type Pptx = Extract<OfficeView, { type: 'pptx' }>;

export function SlidesView({ view, onSelect }: { view: Pptx; onSelect: OnSelect }) {
  const root = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0.5);
  useEffect(() => {
    const el = root.current!;
    const ro = new ResizeObserver(() => el.clientWidth && setScale(el.clientWidth / view.width));
    ro.observe(el);
    return () => ro.disconnect();
  }, [view.width]);

  const marks = useMemo(() => view.slides.flatMap((s) => s.shapes.filter((x) => x.changed).map((x) => `${s.n}|${x.id}|${JSON.stringify(x.text ?? x.table ?? x.style)}`)), [view]);
  useNewestMark(marks, (key) => root.current?.querySelector(`[data-slide="${key.split('|')[0]}"]`)?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }));

  const pick = () => {
    const s = getSelection();
    const text = s?.toString().trim();
    const slide = (s?.anchorNode instanceof Element ? s.anchorNode : s?.anchorNode?.parentElement)?.closest<HTMLElement>('[data-slide]');
    if (text && slide && root.current?.contains(slide)) onSelect(`Folie ${slide.dataset.slide}, ${quoteForChat(text)}`);
  };
  return (
    <div className="live-slides" ref={root} onPointerUp={pick}>
      {view.slides.map((s) => (
        <section key={s.n} data-slide={s.n} className="live-slide-row" aria-label={`Folie ${s.n}`}>
          <p className="live-slide-head">
            <span>
              Folie {s.n}
              {s.hidden ? ' (ausgeblendet)' : ''}
            </span>
            <button type="button" className="link small" onClick={() => onSelect(`Folie ${s.n}`)}>
              Zu dieser Folie schreiben
            </button>
          </p>
          <div className="live-slide" style={{ height: view.height * scale }}>
            <Slide slide={s} images={view.images} width={view.width} height={view.height} scale={scale} />
          </div>
          {s.notes && (
            <details className="live-notes">
              <summary>Notizen</summary>
              <p>{s.notes}</p>
            </details>
          )}
        </section>
      ))}
    </div>
  );
}

const Slide = memo(function Slide({ slide, images, width, height, scale }: { slide: SlideView; images: string[]; width: number; height: number; scale: number }) {
  return (
    <div className="live-canvas" style={{ width, height, transform: `scale(${scale})`, background: slide.background }}>
      {slide.backgroundImage !== undefined && <img className="live-fill" src={images[slide.backgroundImage]} alt="" />}
      {slide.shapes.map((s, i) => (
        <Shape key={`${s.id}-${i}`} shape={s} images={images} />
      ))}
    </div>
  );
});

/** Pfeilspitze am Ende einer Linie */
function Tip({ from, to, size, color }: { from: [number, number]; to: [number, number]; size: number; color: string }) {
  const turn = (Math.atan2(to[1] - from[1], to[0] - from[0]) * 180) / Math.PI;
  return <path d={`M0 0L${-size} ${-size / 2}L${-size} ${size / 2}Z`} fill={color} transform={`translate(${to[0]} ${to[1]}) rotate(${turn})`} />;
}

function Shape({ shape: s, images }: { shape: ShapeView; images: string[] }) {
  const place: CSSProperties = { left: s.x, top: s.y, width: s.w, height: s.h };
  const cls = `live-shape${s.changed ? ' is-changed' : ''}`;
  if (s.line) {
    const { color, width, flip, points, dashed, head, tail } = s.line;
    if (points) {
      return (
        <svg className={cls} style={{ ...place, width: Math.max(s.w, 1), height: Math.max(s.h, 1), overflow: 'visible' }} aria-hidden>
          <polyline points={points.map((p) => p.join(',')).join(' ')} fill="none" stroke={color} strokeWidth={width} strokeDasharray={dashed ? `${width * 4} ${width * 3}` : undefined} />
          {tail && <Tip from={points.at(-2)!} to={points.at(-1)!} size={width * 3} color={color} />}
          {head && <Tip from={points[1]!} to={points[0]!} size={width * 3} color={color} />}
        </svg>
      );
    }
    return (
      <svg className={cls} style={{ ...place, width: Math.max(s.w, 1), height: Math.max(s.h, 1) }} aria-hidden>
        <line x1={0} y1={flip ? s.h : 0} x2={s.w} y2={flip ? 0 : s.h} stroke={color} strokeWidth={width} />
      </svg>
    );
  }
  const { transform, clipPath, ...look } = s.style;
  return (
    <div className={cls} style={{ ...place, ...(transform ? { transform: String(transform) } : {}) }}>
      <div className="live-fill" style={{ ...look, ...(clipPath ? { clipPath: String(clipPath) } : {}) }}>
        {s.image !== undefined && <img className="live-fill" src={images[s.image]} alt="" />}
      </div>
      {s.label && <div className="live-label">{s.label} (hier nicht darstellbar)</div>}
      {s.table && (
        <table className="live-table">
          <colgroup>
            {s.table.widths.map((w, i) => (
              <col key={i} style={{ width: w }} />
            ))}
          </colgroup>
          <tbody>
            {s.table.rows.map((r, i) => (
              <tr key={i} style={{ height: r.height }}>
                {r.cells.map((c, k) => (
                  <td key={k} colSpan={c.colSpan} rowSpan={c.rowSpan} style={c.style}>
                    <Paragraphs list={c.paragraphs} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {s.text && (
        <div className="live-text" style={s.text.style}>
          <Paragraphs list={s.text.paragraphs} />
        </div>
      )}
    </div>
  );
}

function Paragraphs({ list }: { list: TextParagraph[] }) {
  return list.map((p, i) => (
    <p key={i} style={p.style}>
      {p.bullet && (
        <span className="live-bullet" style={p.bullet.style} aria-hidden>
          {p.bullet.text}
        </span>
      )}
      {p.runs.map((r, k) => (
        <span key={k} style={r.style}>
          {r.text}
        </span>
      ))}
    </p>
  ));
}
