/** Platz für den Office-Editor in der Vorschau und das Kärtchen mit Dokument und Auswahl am Eingabefeld */
import { FileText, X } from '@phosphor-icons/react';
import { useEffect, useRef } from 'react';
import { app } from '../../state/app';
import { officeContextLabel } from '../../state/features/office-context';
import { useApp } from '../hooks';

export function EditorSlot({ path }: { path: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const conflict = useApp((s) => s.office[path]?.status === 'conflict');
  useEffect(() => app.officeEditors.show(path, ref.current!), [path]);
  return (
    <>
      {conflict && (
        <div className="office-conflict" role="alert">
          <p>Die Datei wurde inzwischen außerhalb geändert. Ich habe nichts überschrieben.</p>
          <div className="office-conflict-actions">
            <button type="button" className="btn" onClick={() => void app.officeEditors.keepCopy(path).then((p) => app.toast(`Deine Fassung liegt in ${p}.`), (e) => app.toast((e as Error).message, 'error'))}>
              Meine Fassung als Kopie sichern
            </button>
            <button type="button" className="quiet-btn" onClick={() => app.officeEditors.reload(path)}>
              Meine Änderungen verwerfen
            </button>
          </div>
        </div>
      )}
      <div className="office-slot" ref={ref}>
        <p className="quiet">Das Dokument wird geöffnet …</p>
      </div>
    </>
  );
}

export function OfficeContextChip() {
  const label = useApp((s) => {
    const c = app.officeContext(s);
    return c && officeContextLabel(c);
  });
  if (!label) return null;
  return (
    <div className="office-context" title="Geht mit deiner Nachricht mit">
      <FileText size={16} aria-hidden />
      <span>{label}</span>
      <button type="button" className="icon-btn" aria-label="Nicht mitschicken" onClick={() => app.dismissOfficeContext()}>
        <X size={12} />
      </button>
    </div>
  );
}
