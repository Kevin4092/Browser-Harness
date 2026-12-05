import { completeCommands } from '@bh/agent-core';
import type { ContentPart } from '@bh/model-client';
import { ArrowBendDownRight, ArrowUp, At, Image as ImageIcon, Microphone, Notebook, Stop, X } from '@phosphor-icons/react';
import { type Recording, startRecording } from './speech';
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { app } from '../state/app';
import { useApp } from './hooks';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

export interface Suggestion {
  value: string;
  label: string;
  hint?: string;
}

/** Ordner aus der Dateiliste (mit abschließendem „/“) */
export function folderPaths(paths: string[]): string[] {
  const dirs = new Set<string>();
  for (const p of paths) {
    const parts = p.split('/');
    for (let i = 1; i < parts.length; i++) dirs.add(`${parts.slice(0, i).join('/')}/`);
  }
  return [...dirs];
}

/** Dateivorschläge für „@…“: Präfix im Dateinamen zuerst, dann Teiltreffer im Pfad */
export function fileSuggestions(paths: string[], query: string, max = 8): Suggestion[] {
  const q = query.toLowerCase();
  const scored: { p: string; s: number }[] = [];
  for (const p of paths) {
    const lower = p.toLowerCase();
    const name = lower.replace(/\/$/, '').split('/').pop() ?? lower;
    let s = -1;
    if (!q) s = 1;
    else if (name.startsWith(q)) s = 3;
    else if (name.includes(q)) s = 2;
    else if (lower.includes(q)) s = 1;
    if (s > 0) scored.push({ p, s });
    if (scored.length > 2000) break;
  }
  scored.sort((a, b) => b.s - a.s || a.p.length - b.p.length || a.p.localeCompare(b.p));
  return scored.slice(0, max).map(({ p }) => {
    const isDir = p.endsWith('/');
    const clean = isDir ? p.slice(0, -1) : p;
    const parent = clean.includes('/') ? clean.slice(0, clean.lastIndexOf('/')) : undefined;
    return { value: p, label: `${clean.split('/').pop() ?? clean}${isDir ? '/' : ''}`, hint: isDir ? `Ordner${parent ? ` in ${parent}` : ''}` : parent };
  });
}

export function mentionFor(path: string): string {
  return /\s/.test(path) ? `@"${path}"` : `@${path}`;
}

function outboxText(m: string | ContentPart[]): string {
  if (typeof m === 'string') return m;
  const t = m.find((p): p is Extract<ContentPart, { type: 'text' }> => p.type === 'text');
  return t?.text ?? 'Bild';
}

/** Große Bilder vor dem Senden verkleinern (lange Seite höchstens 1600 px) */
export async function downscaleImage(file: File, maxSide = 1600): Promise<string> {
  const original = await readAsDataUrl(file);
  if (typeof createImageBitmap === 'undefined') return original;
  let bmp: ImageBitmap;
  try {
    bmp = await createImageBitmap(file);
  } catch {
    return original;
  }
  const scale = Math.min(1, maxSide / Math.max(bmp.width, bmp.height));
  if (scale === 1 && file.size < 1.5 * 1024 * 1024) {
    bmp.close();
    return original;
  }
  const w = Math.round(bmp.width * scale);
  const h = Math.round(bmp.height * scale);
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return original;
  const png = file.type === 'image/png' || file.type === 'image/gif';
  if (!png) {
    ctx.fillStyle = '#fff';
    ctx.fillRect(0, 0, w, h);
  }
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  // Bildschirmfotos (PNG) bleiben scharf, solange sie nicht zu groß werden; Fotos als JPEG
  let out = png ? canvas.toDataURL('image/png') : canvas.toDataURL('image/jpeg', 0.85);
  if (png && out.length > 2_000_000) out = canvas.toDataURL('image/jpeg', 0.88);
  return out.length < original.length ? out : original;
}

function readAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(r.error);
    r.readAsDataURL(file);
  });
}

/** Entwurf über das Ausblenden hinweg (bei Rückfragen ersetzt das Rückfragefeld die Eingabe) */
let savedDraft = '';

export function Composer() {
  const [text, setTextState] = useState(() => savedDraft);
  const setText: typeof setTextState = (v) =>
    setTextState((cur) => {
      const next = typeof v === 'function' ? v(cur) : v;
      savedDraft = next;
      return next;
    });
  const [images, setImages] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  /** Cursorposition, die nach dem nächsten Rendern gesetzt wird (synchron, damit schnelles Tippen nicht verrutscht) */
  const pendingCaret = useRef<number | null>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const running = useApp((s) => s.live.running);
  const fileIndex = useApp((s) => s.fileIndex);
  const skills = useApp((s) => s.skills);
  const outbox = useApp((s) => s.outbox);
  const steering = useApp((s) => s.steering);
  const commands = useApp((s) => s.extensions.commands);
  const resources = useApp((s) => s.extensions.resources);
  const insert = useApp((s) => s.composerInsert);
  const vision = useApp((s) => !!s.config?.models.find((m) => m.id === s.session.modelId)?.profile.vision);
  const hasFolder = useApp((s) => s.folders.length > 0);
  const stt = useApp((s) => !!(s.config?.features as { stt?: boolean } | undefined)?.stt);
  const voiceMode = useApp((s) => s.settings.voiceMode);

  useEffect(() => {
    if (!insert) return;
    app.consumeComposerInsert(insert.nonce);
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

  useLayoutEffect(() => {
    const el = ta.current;
    if (el && pendingCaret.current !== null) {
      el.focus();
      el.setSelectionRange(pendingCaret.current, pendingCaret.current);
      pendingCaret.current = null;
    }
  }, [text]);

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
      const items = completeCommands(slash[1]!, skills, commands)
        .filter((c) => c.name !== slash[1])
        .map((c) => ({ value: `/${c.name}${c.args ? ' ' : ''}`, label: `/${c.name}`, hint: c.args ? `${c.args} · ${c.description}` : c.description }));
      return { kind: 'command' as const, start: 0, query: slash[1]!, items };
    }
    const at = /(^|\s)@([^\s@"]*)$/.exec(before);
    if (at && (hasFolder || resources.length)) {
      const start = before.length - at[2]!.length - 1;
      const q = at[2]!;
      const res = resources
        .map((r) => ({ value: `${r.server}:${r.uri}`, label: r.name || r.uri, hint: `${r.server} · ${r.uri}` }))
        .filter((r) => !q || r.value.toLowerCase().includes(q.toLowerCase()) || r.label.toLowerCase().includes(q.toLowerCase()))
        .slice(0, 4);
      const files = hasFolder ? fileSuggestions([...fileIndex, ...folderPaths(fileIndex)], q, 8 - res.length) : [];
      return { kind: 'file' as const, start, query: q, items: [...files, ...res] };
    }
    return null;
  }, [text, caret, skills, commands, fileIndex, hasFolder, resources]);

  const key = completion ? `${completion.kind}:${completion.start}:${completion.query}` : null;
  const showCompletion = !!completion && completion.items.length > 0 && dismissed !== key;

  useEffect(() => setSel(0), [key]);

  function applyCompletion(i: number) {
    if (!completion) return;
    const item = completion.items[i];
    if (!item) return;
    const insertText = completion.kind === 'file' ? (item.value.endsWith('/') ? mentionFor(item.value) : `${mentionFor(item.value)} `) : item.value;
    const next = text.slice(0, completion.start) + insertText + text.slice(caret);
    setText(next);
    const pos = completion.start + insertText.length;
    pendingCaret.current = pos;
    setCaret(pos);
  }

  function submit(later = false) {
    if (!text.trim() && !images.length) return;
    void app.submit(text, images, { later });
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
      submit(running && (e.ctrlKey || e.metaKey));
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
      if (f.size > MAX_IMAGE_BYTES * 4) {
        app.toast(`${f.name} ist zu groß (höchstens 32 MB).`, 'warning');
        continue;
      }
      const url = await downscaleImage(f);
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
      {steering.length > 0 && (
        <ul className="outbox" aria-label="Eingesteuerte Nachrichten" aria-live="polite">
          {steering.map((m, i) => (
            <li key={i}>
              <ArrowBendDownRight size={14} aria-hidden />
              <span className="quiet">Fließt beim nächsten Schritt ein:</span> {m}
            </li>
          ))}
        </ul>
      )}
      {outbox.length > 0 && (
        <ul className="outbox" aria-label="Wartende Nachrichten">
          {outbox.map((m, i) => (
            <li key={i}>
              <span className="quiet">Wird gesendet, sobald ich fertig bin:</span> {m.display ?? outboxText(m.input)}
              <button type="button" className="icon-btn" aria-label="Wartende Nachricht entfernen" onClick={() => app.removeFromOutbox(i)}>
                <X size={14} />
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
                  <X size={12} />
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
                <At size={16} aria-hidden /> Datei
              </button>
            )}
            {stt && (
            <MicButton
              onText={(t) => {
                if (voiceMode) {
                  void app.submit(t, []);
                  return;
                }
                setText((cur) => `${cur}${cur && !/\s$/.test(cur) ? ' ' : ''}${t}`);
                requestAnimationFrame(() => ta.current?.focus());
              }}
            />
          )}
            <button type="button" className="quiet-btn" onClick={() => fileInput.current?.click()}>
              <ImageIcon size={16} aria-hidden /> Bild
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
          {text.trim().startsWith('#') && !text.trim().startsWith('##') ? (
            <span className="composer-hint">
              <Notebook size={14} aria-hidden /> Wird als Notiz ins Gedächtnis übernommen
            </span>
          ) : running && text.trim() ? (
            <span className="composer-hint">Enter: einsteuern · Strg+Enter: nach Abschluss senden</span>
          ) : null}
          {running && !text.trim() && !images.length ? (
            <button type="button" className="send-btn is-stop" onClick={() => app.abort()} aria-label="Abbrechen (Esc)" title="Abbrechen (Esc)">
              <Stop size={18} />
            </button>
          ) : (
            <button type="button" className="send-btn" onClick={() => submit()} disabled={!text.trim() && !images.length} aria-label={running ? 'Einsteuern (Enter)' : 'Senden (Enter)'} title={running ? 'Einsteuern (Enter)' : 'Senden (Enter)'}>
              <ArrowUp size={18} />
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const MAX_RECORD_SECONDS = 120;

/** Diktat: Klick startet/stoppt, Esc bricht ab, Pegelanzeige, Zeitlimit */
function MicButton({ onText }: { onText(text: string): void }) {
  const [state, setState] = useState<'idle' | 'recording' | 'working'>('idle');
  const [level, setLevel] = useState(0);
  const [seconds, setSeconds] = useState(0);
  const rec = useRef<Recording | null>(null);

  const finish = async () => {
    const r = rec.current;
    rec.current = null;
    if (!r) return;
    setState('working');
    try {
      const audio = await r.stop();
      if (!audio) {
        setState('idle');
        return;
      }
      const { text } = await app.gateway.transcribe(audio.data, audio.mimeType, 'de');
      if (text.trim()) onText(text.trim());
      else app.toast('Ich habe nichts verstanden. Versuch es noch einmal.', 'warning');
    } catch (e) {
      app.toast(`Die Sprache konnte nicht umgewandelt werden: ${(e as Error).message}`, 'error');
    } finally {
      setState('idle');
    }
  };

  const cancel = () => {
    rec.current?.cancel();
    rec.current = null;
    setState('idle');
  };

  useEffect(() => {
    if (state !== 'recording') return;
    const started = Date.now();
    let raf = 0;
    const tick = () => {
      setLevel(rec.current?.level() ?? 0);
      const s = Math.floor((Date.now() - started) / 1000);
      setSeconds(s);
      if (s >= MAX_RECORD_SECONDS) {
        void finish();
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        cancel();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => {
      cancelAnimationFrame(raf);
      window.removeEventListener('keydown', onKey, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  useEffect(() => () => rec.current?.cancel(), []);

  if (state === 'recording') {
    return (
      <span className="mic-recording" role="status">
        <button type="button" className="quiet-btn is-recording" onClick={() => void finish()} aria-label="Aufnahme beenden und umwandeln">
          <Microphone size={16} aria-hidden /> Fertig
        </button>
        <span className="mic-level" aria-hidden>
          <span style={{ transform: `scaleX(${Math.max(0.04, level)})` }} />
        </span>
        <span className="quiet small">
          {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, '0')} · Esc bricht ab
        </span>
      </span>
    );
  }
  return (
    <button
      type="button"
      className="quiet-btn"
      disabled={state === 'working'}
      onClick={async () => {
        try {
          rec.current = await startRecording();
          setSeconds(0);
          setState('recording');
        } catch (e) {
          app.toast((e as Error).message, 'warning');
        }
      }}
      aria-label="Spracheingabe"
      title="Spracheingabe"
    >
      <Microphone size={16} aria-hidden /> {state === 'working' ? 'Wird umgewandelt …' : 'Sprechen'}
    </button>
  );
}
