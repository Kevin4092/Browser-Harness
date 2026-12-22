/** Ziehgriff am linken Rand des Seitenbereichs (Maus, Finger, Tastatur; Doppelklick setzt zurück) */
import { useEffect, useRef, useState, type PointerEvent } from 'react';
import { clampWidth, keyWidth, PANEL_MIN, panelMax } from '../state/features/side-width';

export function SideGrip({ onWidth }: { onWidth(width: number | null): void }) {
  const ref = useRef<HTMLDivElement>(null);
  const drag = useRef<{ x: number; start: number; width: number | null } | null>(null);
  const [size, setSize] = useState({ now: PANEL_MIN, max: PANEL_MIN });
  const panel = () => ref.current!.parentElement!;
  const area = () => panel().parentElement!;

  useEffect(() => {
    const measure = () => setSize({ now: Math.round(panel().getBoundingClientRect().width), max: panelMax(area().clientWidth) });
    const observer = new ResizeObserver(measure);
    observer.observe(panel());
    observer.observe(area());
    return () => {
      observer.disconnect();
      document.body.classList.remove('zieht-breite');
    };
  }, []);

  const end = () => {
    const d = drag.current;
    if (!d) return;
    drag.current = null;
    document.body.classList.remove('zieht-breite');
    if (d.width !== null) onWidth(d.width);
  };

  const move = (e: PointerEvent) => {
    const d = drag.current;
    if (!d || (d.width === null && e.clientX === d.x)) return;
    d.width = clampWidth(d.start + d.x - e.clientX, area().clientWidth);
    // Während des Ziehens direkt am Element: Das Gespräch soll nicht bei jeder Bewegung neu aufgebaut werden
    area().style.setProperty('--side-own', `${d.width}px`);
    area().setAttribute('data-own', '');
  };

  return (
    <div
      ref={ref}
      className="side-grip"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Breite des Seitenbereichs"
      aria-valuenow={size.now}
      aria-valuemin={PANEL_MIN}
      aria-valuemax={size.max}
      title="Ziehen ändert die Breite, Doppelklick setzt sie zurück"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.focus();
        e.currentTarget.setPointerCapture(e.pointerId);
        // Rahmen (Office-Editor, HTML-Ansicht) würden sonst die Zeigerereignisse schlucken
        document.body.classList.add('zieht-breite');
        drag.current = { x: e.clientX, start: panel().getBoundingClientRect().width, width: null };
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => onWidth(null)}
      onKeyDown={(e) => {
        const next = keyWidth(e.key, panel().getBoundingClientRect().width, area().clientWidth, e.shiftKey);
        if (next === null) return;
        e.preventDefault();
        onWidth(next);
      }}
    />
  );
}
