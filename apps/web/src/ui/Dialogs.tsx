import { DownloadSimple, FolderOpen } from '@phosphor-icons/react';
import { useEffect, useMemo, useState } from 'react';
import { relativeTime } from '../agent/stores/folders';
import { app, type Dialog as DialogState } from '../state/app';
import { Dialog } from './Dialog';
import { useApp, useAsync } from './hooks';
import { Markdown } from './Markdown';
import { OverviewDialog } from './Overview';
import { CommandPalette } from './features/CommandPalette';
import { ShareDialog } from './features/ShareDialog';

export function Dialogs() {
  const dialog = useApp((s) => s.dialog);
  if (!dialog) return null;
  const close = () => app.openDialog(null);
  switch (dialog.type) {
    case 'rewind-list':
      return <RewindList onClose={close} />;
    case 'rewind':
      return <RewindDialog key={dialog.turn} turn={dialog.turn} text={dialog.text} onClose={close} />;
    case 'knowledge-save':
      return <KnowledgeSaveDialog dialog={dialog} onClose={close} />;
    case 'skills':
      return <SkillsDialog onClose={close} />;
    case 'upload':
      return <UploadDialog add={dialog.add} onClose={close} />;
    case 'overview':
      return <OverviewDialog what={dialog.what} onClose={close} />;
    case 'revert':
      return <RevertDialog dialog={dialog} />;
    case 'palette':
      return <CommandPalette onClose={close} />;
    case 'share':
      return <ShareDialog sessionId={dialog.sessionId} onClose={close} />;
    case 'image':
      return (
        <Dialog
          title={dialog.title ?? 'Bild'}
          wide
          onClose={close}
          footer={
            <>
              <a
                className="btn btn-quiet"
                href={dialog.src}
                download={`${(dialog.title ?? 'bild').replace(/[^a-zA-Z0-9äöüÄÖÜß._-]+/g, '_')}.png`}
              >
                <DownloadSimple size={15} aria-hidden /> Herunterladen
              </a>
              <button type="button" className="btn btn-quiet" onClick={close}>
                Schließen
              </button>
            </>
          }
        >
          <img className="lightbox-img" src={dialog.src} alt={dialog.title ?? 'Bild'} />
        </Dialog>
      );
  }
}

function RevertDialog({ dialog }: { dialog: Extract<DialogState, { type: 'revert' }> }) {
  const [revert, setRevert] = useState(true);
  return (
    <Dialog
      title="Dateiänderungen zurücknehmen?"
      onClose={() => dialog.resolve(null)}
      footer={
        <>
          <button type="button" className="btn btn-primary" autoFocus onClick={() => dialog.resolve(revert)}>
            {dialog.action}
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => dialog.resolve(null)}>
            Abbrechen
          </button>
        </>
      }
    >
      <p>Ab dieser Nachricht wurden Dateien geändert. Die bisherige Antwort bleibt als Version erhalten.</p>
      <ul className="file-list">
        {dialog.paths.map((p) => (
          <li key={p}>{p}</li>
        ))}
      </ul>
      <label className="toggle">
        <input type="checkbox" checked={revert} onChange={(e) => setRevert(e.target.checked)} />
        <span>Diese Änderungen vorher zurücknehmen (empfohlen) – sonst arbeite ich mit dem aktuellen Stand der Dateien weiter.</span>
      </label>
    </Dialog>
  );
}

function RewindList({ onClose }: { onClose(): void }) {
  const turns = useApp((s) => s.session.turns);
  const list = [...turns].reverse();
  return (
    <Dialog title="Zu welchem Schritt zurück?" onClose={onClose}>
      <p className="quiet">Wähle eine deiner Nachrichten. Alles danach wird rückgängig gemacht – auf Wunsch auch die Änderungen an den Dateien.</p>
      <ul className="choice-list">
        {list.map((t) => (
          <li key={t.turn}>
            <button type="button" className="choice" onClick={() => app.openDialog({ type: 'rewind', turn: t.turn, text: t.text })}>
              <span>
                <span className="choice-label">{t.text || '(ohne Text)'}</span>
                <span className="choice-desc">{relativeTime(t.time)}</span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function RewindDialog({ turn, text, onClose }: { turn: number; text: string; onClose(): void }) {
  const { data, loading, error } = useAsync(() => app.rewindPreview(turn), [turn]);
  const [what, setWhat] = useState<'both' | 'conversation'>('both');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const files = data?.paths ?? [];

  return (
    <Dialog
      title="Hierhin zurück"
      onClose={onClose}
      footer={
        <>
          <button
            type="button"
            className="btn btn-primary"
            disabled={busy || loading}
            onClick={async () => {
              setBusy(true);
              const e = await app.rewind(turn, what === 'both', true);
              setBusy(false);
              if (e) setErr(e);
            }}
          >
            {busy ? 'Wird zurückgespult …' : 'Zurückspulen'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Abbrechen
          </button>
        </>
      }
    >
      <p>
        Ich setze das Gespräch auf den Stand vor dieser Nachricht zurück:
      </p>
      <blockquote className="rewind-quote">{text || '(ohne Text)'}</blockquote>
      <fieldset className="radio-group">
        <legend className="sr-only">Was soll zurückgesetzt werden?</legend>
        <label className={`choice${what === 'both' ? ' is-on' : ''}`}>
          <input type="radio" name="rewind" checked={what === 'both'} onChange={() => setWhat('both')} />
          <span>
            <span className="choice-label">Dateien und Gespräch</span>
            <span className="choice-desc">Stellt die Dateien so her, wie sie vor diesem Schritt waren.</span>
          </span>
        </label>
        <label className={`choice${what === 'conversation' ? ' is-on' : ''}`}>
          <input type="radio" name="rewind" checked={what === 'conversation'} onChange={() => setWhat('conversation')} />
          <span>
            <span className="choice-label">Nur das Gespräch</span>
            <span className="choice-desc">Die Dateien bleiben, wie sie jetzt sind.</span>
          </span>
        </label>
      </fieldset>
      <h3 className="section-title">Betroffene Dateien</h3>
      {loading && <p className="quiet">Wird ermittelt …</p>}
      {error && <p className="error-text">{error}</p>}
      {data && !files.length && <p className="quiet">Seit diesem Schritt wurden keine Dateien geändert.</p>}
      {files.length > 0 && (
        <ul className={`file-list${what === 'conversation' ? ' is-muted' : ''}`}>
          {files.map((p) => (
            <li key={p}>{p}</li>
          ))}
        </ul>
      )}
      {data && !data.conversationExact && <p className="warning-text">Der Verlauf wurde inzwischen zusammengefasst; das Gespräch lässt sich nicht mehr genau auf diesen Stand setzen.</p>}
      {err && <p className="error-text">{err}</p>}
    </Dialog>
  );
}

function KnowledgeSaveDialog({ dialog, onClose }: { dialog: Extract<DialogState, { type: 'knowledge-save' }>; onClose(): void }) {
  const knowledge = useApp((s) => s.knowledge);
  const writable = useMemo(() => knowledge.bases.filter((b) => b.myRole !== 'reader'), [knowledge.bases]);
  const [baseId, setBaseId] = useState('');
  const [title, setTitle] = useState(dialog.title);
  const [tags, setTags] = useState('');
  const [content, setContent] = useState(dialog.content);
  const [preview, setPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);

  useEffect(() => setContent(dialog.content), [dialog.content]);
  useEffect(() => {
    if (!baseId && writable.length) setBaseId(writable[0]!.id);
  }, [writable, baseId]);

  const save = async () => {
    setBusy(true);
    setErr(null);
    try {
      const e = await app.gateway.saveKnowledgeEntry(baseId, {
        title: title.trim(),
        content,
        tags: tags.split(',').map((t) => t.trim()).filter(Boolean),
        source: dialog.source,
      });
      const base = writable.find((b) => b.id === baseId);
      app.toast(`„${e.title}“ ist jetzt im Wissen „${base?.name ?? ''}“ gespeichert.`);
      void app.loadKnowledge();
      onClose();
    } catch (e) {
      setErr((e as Error).message);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog
      title="Als Wissen speichern"
      wide
      onClose={onClose}
      footer={
        <>
          <button type="button" className="btn btn-primary" disabled={busy || !baseId || !title.trim() || !content.trim() || dialog.loading} onClick={() => void save()}>
            {busy ? 'Wird gespeichert …' : 'Speichern'}
          </button>
          <button type="button" className="btn btn-quiet" onClick={onClose}>
            Abbrechen
          </button>
        </>
      }
    >
      {knowledge.status === 'unavailable' || knowledge.status === 'error' ? (
        <p className="warning-text">{knowledge.error}</p>
      ) : !writable.length && knowledge.status === 'ready' ? (
        <p>
          Du hast noch keine Sammlung, in die du schreiben darfst.{' '}
          <button
            type="button"
            className="link"
            onClick={() => {
              onClose();
              app.go('knowledge');
            }}
          >
            Sammlung anlegen
          </button>
        </p>
      ) : (
        <div className="form">
          <label className="field">
            <span>Sammlung</span>
            <select value={baseId} onChange={(e) => setBaseId(e.target.value)}>
              {writable.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            <span>Titel</span>
            <input value={title} onChange={(e) => setTitle(e.target.value)} />
          </label>
          <label className="field">
            <span>Schlagworte</span>
            <input value={tags} onChange={(e) => setTags(e.target.value)} placeholder="durch Kommas getrennt, z. B. Vertrag, Müller" />
          </label>
          {dialog.source && <p className="quiet small">Quelle: {dialog.source}</p>}
          <div className="field">
            <span className="field-row">
              <span>Inhalt</span>
              <button type="button" className="link small" onClick={() => setPreview(!preview)}>
                {preview ? 'Bearbeiten' : 'Vorschau'}
              </button>
            </span>
            {dialog.loading ? (
              <p className="quiet">Text wird aus der Datei gelesen …</p>
            ) : preview ? (
              <div className="md-preview">
                <Markdown text={content} />
              </div>
            ) : (
              <textarea rows={12} value={content} onChange={(e) => setContent(e.target.value)} aria-label="Inhalt in Markdown" />
            )}
          </div>
          {dialog.error && <p className="error-text">{dialog.error}</p>}
        </div>
      )}
      {err && <p className="error-text">{err}</p>}
    </Dialog>
  );
}

function SkillsDialog({ onClose }: { onClose(): void }) {
  const skills = useApp((s) => s.skills);
  const label = { company: 'Firma', workspace: 'Ordner', personal: 'Persönlich' } as const;
  return (
    <Dialog title="Skills" onClose={onClose}>
      <p className="quiet">Skills sind gespeicherte Arbeitsanleitungen. Ich lade sie selbst, wenn sie passen – oder du startest sie mit /name.</p>
      {!skills.length && <p>Es sind keine Skills eingerichtet. Eigene Skills legst du in den Einstellungen an.</p>}
      <ul className="choice-list">
        {skills.map((s) => (
          <li key={s.name}>
            <button
              type="button"
              className="choice"
              onClick={() => {
                app.insertIntoComposer(`/${s.name} `);
                onClose();
              }}
            >
              <span>
                <span className="choice-label">/{s.name}</span>
                <span className="choice-desc">
                  {s.description} · {label[s.source]}
                </span>
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Dialog>
  );
}

function UploadDialog({ add, onClose }: { add?: boolean; onClose(): void }) {
  const [busy, setBusy] = useState(false);
  return (
    <Dialog title="Ordner hochladen" onClose={onClose}>
      <p>
        Dein Browser kann Ordner nicht direkt freigeben. Das geht nur in <strong>Microsoft Edge</strong> oder <strong>Google Chrome</strong>.
      </p>
      <p>Du kannst trotzdem arbeiten: Lade den Ordner hoch. Ich arbeite dann mit einer Kopie im Browser; geänderte Dateien lädst du anschließend herunter. Deine Originale bleiben unverändert.</p>
      <label className="btn btn-primary upload-btn">
        <FolderOpen size={18} aria-hidden />
        {busy ? 'Wird geladen …' : 'Ordner auswählen'}
        <input
          type="file"
          multiple
          className="sr-only"
          {...({ webkitdirectory: '', directory: '' } as Record<string, string>)}
          onChange={async (e) => {
            const files = [...(e.target.files ?? [])];
            setBusy(true);
            await app.uploadFolder(files, { add });
            setBusy(false);
          }}
        />
      </label>
    </Dialog>
  );
}
