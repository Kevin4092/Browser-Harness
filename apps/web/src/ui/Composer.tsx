import { completeCommands } from '@bh/agent-core';
import type { ContentPart } from '@bh/model-client';
import { ArrowUp, At, Image as ImageIcon, Stop, X } from '@phosphor-icons/react';
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, useEffect, useMemo, useRef, useState } from 'react';
import { app } from '../state/app';
import { useApp } from './hooks';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface Suggestion {
  value: string;
  label: string;
  hint?: string;
}

/** Dateivorschläge für „@…“: Präfix im Dateinamen zuerst, dann Teiltreffer im Pfad */
export function fileSuggestions(paths: string[], query: string, max = 8): Suggestion[] {
  const q = query.toLowerCase();
  const scored: { p: string; s: number }[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const name = lower.split('/').pop() ?? lower;
    let s = -1;
    if (!q) s = 1;
    else if (name.startsWith(q)) s = 3;
    else if (name.includes(q)) s = 2;
    else if (lower.includes(q)) s = 1;
    if (s > 0) scored.push({ p, s });
    if (scored.length > 2000) break;
  }
  scored.sort((a, b) => b.s - a.s || a.p.length - b.p.length || a.p.localeCompare(b.p));
  return scored.slice(0, max).map(({ p }) => ({ value: p, label: p.split('/').pop() ?? p, hint: p.includes('/') ? p.slice(0, p.lastIndexOf('/')) : undefined }));
}

export function mentionFor(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

function outboxText(m: string | ContentPart[]): string {
  if (typeof m === 'string') return m;
  const t = m.find((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text');
  return t?.text ?? 'Bild';
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

export function Composer() {
  const [text, setText] = useState('');
  const [images, setImages] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const running = useApp((s) => s.live.running);
  const fileIndex = useApp((s) => s.fileIndex);
  const skills = useApp((s) => s.skills);
  const outbox = useApp((s) => s.outbox);
  const insert = useApp((s) => s.composerInsert);
  const vision = useApp((s) => !!s.config?.models.find((m) => m.id === s.session.modelId)?.profile.vision);
  const hasFolder = useApp((s) => s.folders.length > 0);

  useEffect(() => {
    if (!insert) return;
    let next = insert.text;
    setText((cur) => {
      next = insert.append ? `${cur}${cur && !/\s$/.test(cur) ? ' ' : ''}${insert.text}` : insert.text;
      return next;
    });
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(next.length, next.length);
      setCaret(next.length);
    });
  }, [insert]);

  useEffect(() => {
    const el = ta.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 260)}px`;
  }, [text]);

  // Vervollständigung: „/befehl“ am Anfang oder „@datei“ am Cursor
  const completion = useMemo(() => {
    const before = text.slice(0, caret);
    const slash = /^\/([\p{L}\p{N}_-]*)$/u.exec(before);
    if (slash) {
      const items = completeCommands(slash[1]!, skills)
        .filter((c) => c.name !== slash[1])
        .map((c) => ({ value: `/${c.name}${c.args ? ' ' : ''}`, label: `/${c.name}`, hint: c.args ? `${c.args} · ${c.description}` : c.description }));
      return { kind: 'command' as const, start: 0, query: slash[1]!, items };
    }
    const at = /(^|\s)@([^\s@"]*)$/.exec(before);
    if (at && hasFolder) {
      const start = before.length - at[2]!.length - 1;
      return { kind: 'file' as const, start, query: at[2]!, items: fileSuggestions(fileIndex, at[2]!) };
    }
    return null;
  }, [text, caret, skills, fileIndex, hasFolder]);

  const key = completion ? `${completion.kind}:${completion.start}:${completion.query}` : null;
  const showCompletion = !!completion && completion.items.length > 0 && dismissed !== key;

  useEffect(() => setSel(0), [key]);

  function applyCompletion(i: number) {
    if (!completion) return;
    const item = completion.items[i];
    if (!item) return;
    const insertText = completion.kind === 'file' ? `${mentionFor(item.value)} ` : item.value;
    const next = text.slice(0, completion.start) + insertText + text.slice(caret);
    setText(next);
    const pos = completion.start + insertText.length;
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(pos, pos);
      setCaret(pos);
    });
  }

  function submit() {
    if (!text.trim() && !images.length) return;
    void app.submit(text, images);
    setText('');
    setImages([]);
    setCaret(0);
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (showCompletion && completion) {
      if (e.key === 'ArrowDown') {
        e.preventDefault();
        setSel((s) => (s + 1) % completion.items.length);
        return;
      }
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        setSel((s) => (s - 1 + completion.items.length) % completion.items.length);
        return;
      }
      if (e.key === 'Tab' || (e.key === 'Enter' && !e.shiftKey)) {
        e.preventDefault();
        applyCompletion(sel);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        setDismissed(key);
        return;
      }
    }
    if (e.key === 'Enter' && !e.shiftKey && !e.nativeEvent.isComposing) {
      e.preventDefault();
      submit();
    }
  }

  async function addImageFiles(files: File[]) {
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (!imgs.length) return;
    if (!vision) {
      app.toast('Das gewählte Modell kann keine Bilder sehen. Lege das Bild in den Ordner, dann kann ich es per Texterkennung lesen.', 'warning');
      return;
    }
    for (const f of imgs) {
      if (f.size > MAX_IMAGE_BYTES) {
        app.toast(`${f.name} ist zu groß (höchstens 8 MB).`, 'warning');
        continue;
      }
      const url = await readAsDataUrl(f);
      setImages((l) => [...l, url].slice(0, 6));
    }
  }

  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = [...e.clipboardData.files];
    if (files.some((f) => f.type.startsWith('image/'))) {
      e.preventDefault();
      void addImageFiles(files);
    }
  }

  function insertMention(path: string) {
    const pos = ta.current?.selectionStart ?? text.length;
    const pre = text.slice(0, pos);
    const add = `${pre && !/\s$/.test(pre) ? ' ' : ''}${mentionFor(path)} `;
    const next = pre + add + text.slice(pos);
    setText(next);
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(pos + add.length, pos + add.length);
    });
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const internal = e.dataTransfer.getData('application/x-bh-path');
    if (internal) {
      insertMention(internal);
      return;
    }
    const files = [...e.dataTransfer.files];
    const imgs = files.filter((f) => f.type.startsWith('image/'));
    if (imgs.length) void addImageFiles(imgs);
    for (const f of files.filter((x) => !x.type.startsWith('image/'))) {
      const match = fileIndex.find((p) => p === f.name || p.endsWith(`/${f.name}`));
      if (match) insertMention(match);
      else app.toast(`„${f.name}“ liegt nicht im freigegebenen Ordner. Ziehe Dateien aus dem Dateibaum hierher oder lege sie in den Ordner.`, 'warning');
    }
  }

  return (
    <div className="composer-wrap">
      {outbox.length > 0 && (
        <ul className="outbox" aria-label="Wartende Nachrichten">
          {outbox.map((m, i) => (
            <li key={i}>
              <span className="quiet">Wird gesendet, sobald ich fertig bin:</span> {outboxText(m)}
              <button type="button" className="icon-btn" aria-label="Wartende Nachricht entfernen" onClick={() => app.removeFromOutbox(i)}>
                <X size={14} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <div
        className={`composer${dragOver ? ' is-drop' : ''}`}
        onDragOver={(e) => {
          if (e.dataTransfer.types.includes('Files') || e.dataTransfer.types.includes('application/x-bh-path')) {
            e.preventDefault();
            setDragOver(true);
          }
        }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
      >
        {showCompletion && completion && (
          <ul className="completion" role="listbox" aria-label={completion.kind === 'file' ? 'Dateien' : 'Befehle'}>
            {completion.items.map((it, i) => (
              <li key={it.value} role="option" aria-selected={i === sel}>
                <button
                  type="button"
                  className={i === sel ? 'is-active' : ''}
                  onMouseDown={(e) => {
                    e.preventDefault();
                    applyCompletion(i);
                  }}
                  onMouseEnter={() => setSel(i)}
                >
                  <span className="completion-label">{it.label}</span>
                  {it.hint && <span className="completion-hint">{it.hint}</span>}
                </button>
              </li>
            ))}
          </ul>
        )}
        {images.length > 0 && (
          <div className="attachments">
            {images.map((src, i) => (
              <div key={i} className="attachment">
                <img src={src} alt={`Bild ${i + 1}`} />
                <button type="button" className="icon-btn" aria-label={`Bild ${i + 1} entfernen`} onClick={() => setImages((l) => l.filter((_, k) => k !== i))}>
                  <X size={12} weight="bold" />
                </button>
              </div>
            ))}
          </div>
        )}
        <textarea
          ref={ta}
          value={text}
          rows={1}
          aria-label="Nachricht an den Assistenten"
          placeholder={hasFolder ? 'Was soll ich tun? @ für Dateien, / für Befehle' : 'Was soll ich tun? / für Befehle'}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart);
          }}
          onSelect={(e) => setCaret(e.currentTarget.selectionStart)}
          onKeyDown={onKeyDown}
          onPaste={onPaste}
        />
        <div className="composer-bar">
          <div className="composer-tools">
            {hasFolder && (
              <button
                type="button"
                className="quiet-btn"
                onClick={() => {
                  const pos = ta.current?.selectionStart ?? text.length;
                  const pre = text.slice(0, pos);
                  const add = pre && !/\s$/.test(pre) ? ' @' : '@';
                  setText(pre + add + text.slice(pos));
                  setCaret(pos + add.length);
                  requestAnimationFrame(() => {
                    ta.current?.focus();
                    ta.current?.setSelectionRange(pos + add.length, pos + add.length);
                  });
                }}
              >
                <At size={16} weight="bold" aria-hidden /> Datei
              </button>
            )}
            <button type="button" className="quiet-btn" onClick={() => fileInput.current?.click()}>
              <ImageIcon size={16} weight="bold" aria-hidden /> Bild
            </button>
            <input
              ref={fileInput}
              type="file"
              accept="image/*"
              multiple
              hidden
              onChange={(e) => {
                void addImageFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </div>
          {running && !text.trim() && !images.length ? (
            <button type="button" className="send-btn is-stop" onClick={() => app.abort()} aria-label="Abbrechen (Esc)" title="Abbrechen (Esc)">
              <Stop size={18} weight="fill" />
            </button>
          ) : (
            <button type="button" className="send-btn" onClick={submit} disabled={!text.trim() && !images.length} aria-label="Senden (Enter)" title="Senden (Enter)">
              <ArrowUp size={18} weight="bold" />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
