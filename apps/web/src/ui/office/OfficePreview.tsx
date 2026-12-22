/** Live-Ansicht für Word, Excel und PowerPoint: zeichnet das Dokument, markiert Geändertes, übernimmt eine Auswahl in den Chat. */
import { ChatText, X } from '@phosphor-icons/react';
import { lazy, Suspense, useState } from 'react';
import type { OfficeView } from '@bh/agent-core';
import { app } from '../../state/app';
import { SheetsView } from './SheetsView';
import { SlidesView } from './SlidesView';

const WordView = lazy(() => import('./WordView').then((m) => ({ default: m.WordView })));

/** where = Ortsangabe für den Chat, z. B. „Blatt Umsatz, B2:C5“ */
export type OnSelect = (where: string | null) => void;

export const quoteForChat = (text: string): string => {
  const t = text.replace(/\s+/g, ' ').trim();
  return `„${t.length > 200 ? `${t.slice(0, 200)} …` : t}“`;
};

export function OfficePreview({ path, view, data }: { path: string; view: OfficeView; data?: ArrayBuffer }) {
  const [where, setWhere] = useState<string | null>(null);
  return (
    <div className="live">
      {view.type === 'xlsx' && <SheetsView view={view} onSelect={setWhere} />}
      {view.type === 'pptx' && <SlidesView view={view} onSelect={setWhere} />}
      {view.type === 'docx' && data && (
        <Suspense fallback={<p className="quiet">Wird geladen …</p>}>
          <WordView path={path} data={data} before={view.before} onSelect={setWhere} />
        </Suspense>
      )}
      {where && (
        <div className="live-selection">
          <span className="live-selection-text">{where}</span>
          <button type="button" className="btn" onClick={() => {
              app.askAboutSelection(path, where);
              setWhere(null);
            }}>
            <ChatText size={16} aria-hidden /> Dazu schreiben
          </button>
          <button type="button" className="icon-btn" aria-label="Auswahl verwerfen" onClick={() => setWhere(null)}>
            <X size={14} />
          </button>
        </div>
      )}
    </div>
  );
}
