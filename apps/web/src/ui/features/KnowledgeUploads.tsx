/** Dateien in eine Wissenssammlung hochladen: Ablagefläche und Fortschritt je Datei */
import type { KnowledgeBase } from '@bh/model-client';
import { Check, CircleNotch, File, WarningCircle, X } from '@phosphor-icons/react';
import { useState, type DragEvent, type ReactNode } from 'react';
import { app } from '../../state/app';
import { captureDropped } from '../../state/features/attachments';
import { isActive, statusText, type KnowledgeUpload } from '../../state/features/knowledge-upload';
import { useApp } from '../hooks';

/** Was der Auswahldialog anbietet; ablegen lässt sich jede Datei, das Lesen entscheidet */
export const UPLOAD_ACCEPT =
  '.pdf,.docx,.docm,.dotx,.doc,.xlsx,.xlsm,.xls,.ods,.pptx,.pptm,.ppsx,.ppt,.odt,.odp,.eml,.msg,.txt,.md,.markdown,.csv,.tsv,.html,.htm,.json,.xml,.log,.png,.jpg,.jpeg,.webp,.tif,.tiff';

const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');

async function takeDropped(baseId: string, dt: DataTransfer) {
  // Synchron einsammeln, nach dem ersten await ist die Ablage leer
  const entries = captureDropped(dt);
  const files: File[] = [];
  const rejected: { name: string; reason: string }[] = [];
  for (const e of entries) {
    const handle = await e.handle;
    if (handle?.kind === 'directory') rejected.push({ name: handle.name, reason: 'Das ist ein Ordner. Zieh die Dateien daraus hierher.' });
    else if (e.file) files.push(e.file);
  }
  await app.uploadKnowledge(baseId, files, rejected);
}

/** Bereich, auf den sich Dateien ziehen lassen */
export function UploadArea({ base, enabled, children }: { base: KnowledgeBase; enabled: boolean; children: ReactNode }) {
  const [over, setOver] = useState(false);
  if (!enabled) return <section>{children}</section>;
  return (
    <section
      className={`kb-drop${over ? ' is-over' : ''}`}
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        e.dataTransfer.dropEffect = 'copy';
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        void takeDropped(base.id, e.dataTransfer);
      }}
    >
      {children}
      {over && (
        <p className="kb-drop-hint" aria-hidden>
          In „{base.name}“ hochladen
        </p>
      )}
    </section>
  );
}

export function UploadList({ baseId }: { baseId: string }) {
  const all = useApp((s) => s.knowledgeUploads);
  const list = all.filter((u) => u.baseId === baseId);
  if (!list.length) return null;
  const active = list.filter(isActive);
  const exists = list.filter((u) => u.status === 'exists');
  const done = list.filter((u) => u.status === 'done').length;
  const uploads = app.knowledgeUploader;
  const summary = active.length
    ? `${done} von ${list.length} Dateien übernommen`
    : done
      ? `${done} ${done === 1 ? 'Datei' : 'Dateien'} übernommen`
      : exists.length
        ? 'Schon in dieser Sammlung'
        : 'Nichts übernommen';
  return (
    <div className="kb-uploads">
      <div className="kb-uploads-head">
        <p role="status">{summary}</p>
        {exists.length > 1 && (
          <button type="button" className="btn" onClick={() => uploads.replace(exists.map((u) => u.id))}>
            Alle {exists.length} ersetzen
          </button>
        )}
        <button type="button" className="btn btn-quiet" onClick={() => uploads.remove((active.length ? active : list).map((u) => u.id))}>
          {active.length ? 'Abbrechen' : 'Schließen'}
        </button>
      </div>
      <ul>
        {list.map((u) => (
          <Row key={u.id} u={u} />
        ))}
      </ul>
    </div>
  );
}

function Row({ u }: { u: KnowledgeUpload }) {
  const running = u.status === 'reading' || u.status === 'saving';
  const Icon = running ? CircleNotch : u.status === 'done' ? Check : u.status === 'failed' ? WarningCircle : File;
  return (
    <li className={`kb-upload is-${u.status}`}>
      <Icon size={18} aria-hidden className={running ? 'kb-upload-spin' : undefined} />
      <div className="kb-upload-text">
        <p className="kb-upload-name">{u.name}</p>
        {u.detail && <p className={u.status === 'failed' ? 'error-text' : 'quiet'}>{u.detail}</p>}
      </div>
      <span className="kb-upload-status">{statusText(u)}</span>
      {u.status === 'exists' && (
        <button type="button" className="btn" aria-label={`${u.name} ersetzen`} onClick={() => app.knowledgeUploader.replace([u.id])}>
          Ersetzen
        </button>
      )}
      <button type="button" className="icon-btn" aria-label={`${u.name}: ${isActive(u) ? 'abbrechen' : 'aus der Liste nehmen'}`} title={isActive(u) ? 'Abbrechen' : 'Aus der Liste nehmen'} onClick={() => app.knowledgeUploader.remove([u.id])}>
        <X size={14} />
      </button>
    </li>
  );
}
