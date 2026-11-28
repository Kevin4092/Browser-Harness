/**
 * Kärtchen der Anhänge: unter dem Eingabefeld (mit „wird gelesen …“ und X) und in der gesendeten Nachricht.
 */
import { CircleNotch, File, FileDoc, FileImage, FilePdf, FilePpt, FileText, FileXls, Envelope, Warning, X } from '@phosphor-icons/react';
import { ATTACHMENT_HINT, kindLabel } from '../../state/features/attachments';

export interface AttachmentChip {
  name: string;
  kind?: string;
  /** Text wird noch gewonnen */
  pending?: boolean;
  error?: string;
}

function KindIcon({ kind }: { kind?: string }) {
  const p = { size: 16, 'aria-hidden': true } as const;
  switch (kind) {
    case 'pdf':
      return <FilePdf {...p} />;
    case 'docx':
    case 'odf':
    case 'legacy-office':
      return <FileDoc {...p} />;
    case 'xlsx':
      return <FileXls {...p} />;
    case 'pptx':
      return <FilePpt {...p} />;
    case 'image':
      return <FileImage {...p} />;
    case 'email':
      return <Envelope {...p} />;
    case 'text':
      return <FileText {...p} />;
    default:
      return <File {...p} />;
  }
}

export function AttachmentChips({ items, onRemove }: { items: AttachmentChip[]; onRemove?: (index: number) => void }) {
  if (!items.length) return null;
  const editable = !!onRemove;
  return (
    <div className={`anhang-chips${editable ? ' is-editable' : ''}`}>
      <ul className="anhang-list" aria-label="Anhänge">
        {items.map((it, i) => {
          const label = kindLabel(it.kind);
          return (
            <li key={`${i}:${it.name}`} className={`anhang-chip${it.error ? ' is-error' : ''}${it.pending ? ' is-pending' : ''}`} title={it.error ?? ATTACHMENT_HINT}>
              <span className="anhang-icon">{it.pending ? <CircleNotch size={16} aria-hidden className="anhang-spin" /> : it.error ? <Warning size={16} aria-hidden /> : <KindIcon kind={it.kind} />}</span>
              <span className="anhang-text">
                <span className="anhang-name">{it.name}</span>
                <span className="anhang-meta" aria-live={editable ? 'polite' : undefined}>
                  {it.pending ? 'wird gelesen …' : it.error ? it.error : label}
                </span>
              </span>
              {onRemove && (
                <button type="button" className="icon-btn anhang-remove" aria-label={`Anhang ${it.name} entfernen`} onClick={() => onRemove(i)}>
                  <X size={12} />
                </button>
              )}
            </li>
          );
        })}
      </ul>
      {editable && <p className="anhang-hint">{ATTACHMENT_HINT}</p>}
    </div>
  );
}
