/** Verwaltung: zentrale Word- und PowerPoint-Vorlagen. */
import type { OfficeTemplate } from '@bh/model-client';
import { DownloadSimple, Trash, UploadSimple } from '@phosphor-icons/react';
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { app } from '../state/app';
import { useAsync } from '../ui/hooks';

const KINDS: { kind: OfficeTemplate['kind']; label: string }[] = [
  { kind: 'docx', label: 'Word' },
  { kind: 'pptx', label: 'PowerPoint' },
];
const MAX_BYTES = 30 * 1024 * 1024;

const size = (n: number) => (n < 1024 * 1024 ? `${Math.max(1, Math.round(n / 1024))} KB` : `${(n / 1024 / 1024).toFixed(1).replace('.', ',')} MB`);
const date = (ms: number) => new Date(ms).toLocaleDateString('de-DE', { day: 'numeric', month: 'short', year: 'numeric' });
const hasFiles = (e: DragEvent) => e.dataTransfer.types.includes('Files');

export function OfficeTemplates() {
  const loaded = useAsync(() => app.gateway.officeTemplates(), []);
  const [list, setList] = useState<OfficeTemplate[]>();
  const [status, setStatus] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const uploadBtn = useRef<HTMLButtonElement>(null);
  // Änderungen nacheinander, sonst überholen sich z. B. Pfeiltasten in der Auswahl
  const queue = useRef(Promise.resolve());

  useEffect(() => {
    if (loaded.data) setList(loaded.data.templates);
  }, [loaded.data]);

  const change = (done: string, action: () => Promise<unknown>) => {
    queue.current = queue.current.then(async () => {
      setErrors([]);
      setStatus('');
      try {
        await action();
        setStatus(done);
      } catch (e) {
        setErrors([(e as Error).message]);
      }
      await refresh();
    });
  };

  const refresh = async () => {
    try {
      setList((await app.gateway.officeTemplates()).templates);
      await app.reloadConfig();
    } catch (e) {
      setErrors((l) => [...l, (e as Error).message]);
    }
  };

  const upload = (files: File[]) => {
    if (!files.length) return;
    setBusy(true);
    queue.current = queue.current.then(async () => {
      setErrors([]);
      const done: string[] = [];
      const failed: string[] = [];
      const known = new Set(list?.map((t) => t.id));
      for (const file of files) {
        setStatus(`„${file.name}“ wird hochgeladen …`);
        try {
          if (file.size > MAX_BYTES) throw new Error('Die Datei ist zu groß (höchstens 30 MB).');
          const t = await app.gateway.uploadOfficeTemplate(file.name, new Uint8Array(await file.arrayBuffer()));
          done.push(`„${t.name}“ ${known.has(t.id) ? 'ersetzt' : 'hochgeladen'}`);
          known.add(t.id);
        } catch (e) {
          failed.push(`${file.name}: ${(e as Error).message}`);
        }
      }
      setStatus(done.length ? `${done.join(', ')}.` : '');
      setErrors(failed);
      await refresh();
      setBusy(false);
    });
  };

  const setStandard = (kind: OfficeTemplate['kind'], next: OfficeTemplate | undefined) => {
    const current = list?.find((t) => t.kind === kind && t.standard);
    setList((l) => l?.map((t) => (t.kind === kind ? { ...t, standard: t.id === next?.id } : t)));
    const target = next ?? current;
    if (target) change('Standardvorlage gespeichert.', () => app.gateway.updateOfficeTemplate(target.id, { standard: !!next }));
  };

  const remove = (t: OfficeTemplate) => {
    const extra = t.standard ? ' Sie ist die Standardvorlage; neue Dateien bekommen dann die eingebaute Gestaltung.' : '';
    if (!confirm(`Vorlage „${t.name}“ löschen?${extra} Schon erstellte Dateien bleiben, wie sie sind.`)) return;
    uploadBtn.current?.focus();
    change(`„${t.name}“ gelöscht.`, () => app.gateway.deleteOfficeTemplate(t.id));
  };

  return (
    <section
      className={`settings-section templates${over ? ' is-over' : ''}`}
      aria-labelledby="vorlagen-h"
      onDragOver={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(true);
      }}
      onDragLeave={(e) => {
        if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(e) => {
        if (!hasFiles(e)) return;
        e.preventDefault();
        setOver(false);
        upload([...e.dataTransfer.files]);
      }}
    >
      <h2 id="vorlagen-h" className="section-title">
        Office-Vorlagen
      </h2>
      <p className="quiet">
        Neue Word- und PowerPoint-Dateien, die der Assistent erstellt, sehen aus wie die Standardvorlage. Lade dafür eine Vorlage eurer Firma hoch, zum Beispiel mit Logo, Schrift und Farben. Ohne zentrale Standardvorlage können alle Nutzer unter Einstellungen → Office-Gestaltung aus 10 modernen Stilen wählen. Schon vorhandene Dateien ändern sich nicht.
      </p>
      <div className="template-drop">
        <button ref={uploadBtn} type="button" className="btn btn-primary" disabled={busy || !list} onClick={() => input.current?.click()}>
          <UploadSimple size={16} aria-hidden /> {busy ? 'Wird hochgeladen …' : 'Vorlage hochladen'}
        </button>
        <span className="quiet small">Oder Dateien hierher ziehen: Word (.docx, .dotx) oder PowerPoint (.pptx, .potx), höchstens 30 MB. Eine Datei mit gleichem Namen wird ersetzt.</span>
        <input
          ref={input}
          type="file"
          multiple
          hidden
          accept=".docx,.dotx,.pptx,.potx"
          onChange={(e) => {
            upload([...(e.target.files ?? [])]);
            e.target.value = '';
          }}
        />
      </div>
      <p className="quiet small" role="status">
        {status}
      </p>
      <div role="alert">
        {errors.map((e) => (
          <p key={e} className="error-text">
            {e}
          </p>
        ))}
      </div>
      {loaded.loading && !list && <p className="quiet">Wird geladen …</p>}
      {loaded.error && !list && (
        <p className="error-text">
          {loaded.error}{' '}
          <button type="button" className="quiet-btn" onClick={loaded.reload}>
            Erneut versuchen
          </button>
        </p>
      )}
      {list &&
        KINDS.map(({ kind, label }) => {
          const items = list.filter((t) => t.kind === kind);
          return (
            <fieldset key={kind} className="template-group">
              <legend className="sub-title">{label}</legend>
              {!items.length ? (
                <p className="quiet">Noch keine {label}-Vorlage. Neue Dateien bekommen die eingebaute Gestaltung.</p>
              ) : (
                <>
                  <p className="quiet small">Wähle die Standardvorlage.</p>
                  <ul className="template-list">
                    {items.map((t) => (
                      <li key={t.id} className={t.standard ? 'is-on' : undefined}>
                        <label className="template-choice">
                          <input type="radio" name={`standard-${kind}`} checked={t.standard} onChange={() => setStandard(kind, t)} />
                          <span className="template-name">{t.name}</span>
                        </label>
                        <span className="quiet small">
                          {size(t.size)} · {date(t.updated)}
                        </span>
                        <input
                          key={t.description ?? ''}
                          type="text"
                          className="template-desc"
                          aria-label={`Wofür ist „${t.name}“?`}
                          placeholder="Wofür? z. B. Briefe an Kunden (optional)"
                          maxLength={500}
                          defaultValue={t.description ?? ''}
                          onKeyDown={(e) => e.key === 'Enter' && e.currentTarget.blur()}
                          onBlur={(e) => {
                            const description = e.target.value.trim();
                            if (description !== (t.description ?? '')) change('Beschreibung gespeichert.', () => app.gateway.updateOfficeTemplate(t.id, { description }));
                          }}
                        />
                        <span className="template-actions">
                          <a className="quiet-btn" href={`${app.gateway.baseUrl}/api/templates/${encodeURIComponent(t.id)}/file`} download aria-label={`„${t.name}“ herunterladen`}>
                            <DownloadSimple size={14} aria-hidden /> Herunterladen
                          </a>
                          <button type="button" className="quiet-btn" aria-label={`„${t.name}“ löschen`} onClick={() => remove(t)}>
                            <Trash size={14} aria-hidden /> Löschen
                          </button>
                        </span>
                      </li>
                    ))}
                    <li className={items.some((t) => t.standard) ? undefined : 'is-on'}>
                      <label className="template-choice">
                        <input type="radio" name={`standard-${kind}`} checked={!items.some((t) => t.standard)} onChange={() => setStandard(kind, undefined)} />
                        <span>Keine – eingebaute Gestaltung</span>
                      </label>
                    </li>
                  </ul>
                </>
              )}
            </fieldset>
          );
        })}
    </section>
  );
}
