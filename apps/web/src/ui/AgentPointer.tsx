/**
 * Mauszeiger des Agenten über dem Livebild: gleitet zum Ziel, rahmt das Element ein und zeigt den Klick.
 * Liegt nur in unserer Oberfläche; die Website sieht davon nichts, und Eingaben des Nutzers gehen hindurch.
 */
import type { BrowserPointer } from '@bh/model-client';
import { useEffect, useState } from 'react';

/** So lange bleibt der Zeiger nach der letzten Aktion stehen, wenn der Agent fertig ist */
const LINGER_MS = 2500;
const LABELS: Record<BrowserPointer['action'], string> = { click: 'Klickt', type: 'Schreibt', select: 'Wählt aus', key: 'Drückt eine Taste', scroll: 'Scrollt' };

export function AgentPointer({ pointer, scale, active }: { pointer?: BrowserPointer & { n: number }; scale: number; active: boolean }) {
  const [gone, setGone] = useState(true);
  const n = pointer?.n;
  useEffect(() => {
    if (n === undefined) return;
    setGone(false);
    if (active) return;
    const timer = setTimeout(() => setGone(true), LINGER_MS);
    return () => clearTimeout(timer);
  }, [n, active]);
  if (!pointer || gone) return null;
  const { box, action } = pointer;
  const px = (v: number) => `${v * scale}px`;
  return (
    <div className="agent-pointer" aria-hidden>
      {box && <span key={`b${n}`} className="agent-box" style={{ left: px(box.x), top: px(box.y), width: px(box.width), height: px(box.height) }} />}
      <span className="agent-cursor" style={{ transform: `translate(${px(pointer.x)}, ${px(pointer.y)})` }}>
        {action === 'click' && <span key={`k${n}`} className="agent-click" />}
        <svg width="22" height="24" viewBox="0 0 22 24">
          <path d="M2 2l5.2 17.2 3.6-6.6 7.4-1.5z" />
        </svg>
        <span className="agent-label">{LABELS[action]}</span>
      </span>
    </div>
  );
}
