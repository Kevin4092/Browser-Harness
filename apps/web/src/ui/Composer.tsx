import { completeCommands } from '@bh/agent-core';
import type { ContentPart } from '@bh/model-client';
import { ArrowBendDownRight, ArrowUp, At, Command, Microphone, Notebook, Paperclip, Stop, X } from '@phosphor-icons/react';
import { type Recording, startRecording } from './speech';
import { type ClipboardEvent, type DragEvent, type KeyboardEvent, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { app } from '../state/app';
import { clearDraft, loadDraft, saveDraft } from '../state/features/drafts';
import { OfficeContextChip } from './office/EditorSlot';
import type { Attachment } from '../state/features/attachment-format';
import {
  ATTACH_LIMITS,
  attachedMessage,
  budgetAttachments,
  captureDropped,
  checkAttachable,
  COMMAND_WITH_ATTACHMENT_WARNING,
  type DroppedEntry,
  type FolderRoot,
  decideSend,
  FAILED_ATTACHMENT_WARNING,
  resolveDropped,
  truncatedMessage,
} from '../state/features/attachments';
import { AttachmentChips } from './features/AttachmentChips';
import { useApp } from './hooks';

const MAX_IMAGE_BYTES = 8 * 1024 * 1024;

/** Anhang im Eingabefeld: wird gelesen, ist fertig (result) oder ließ sich nicht lesen (error) */
interface PendingAttachment {
  id: number;
  name: string;
  kind?: string;
  pending: boolean;
  error?: string;
  result?: Attachment;
  /** Sitzung, in der der Anhang entstanden ist */
  session: string;
}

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

export interface ComposerInsert {
  text: string;
  append?: boolean;
  /** `text` ist ein Befehlsname; die bisherige Eingabe bleibt als Argument erhalten */
  command?: boolean;
}

/** Neuer Inhalt des Eingabefelds nach einem Einfügen von außen */
export function applyComposerInsert(current: string, insert: ComposerInsert): string {
  if (insert.command) {
    // wie parseSlashCommand: nach dem Befehlswort Leerraum oder Ende, ein Pfad wie „/home/x“ zählt nicht
    const word = /^\s*\/[\p{L}\p{N}_:.-]*(?=\s|$)/u.exec(current);
    const rest = word ? current.slice(word[0].length) : current.trim() ? ` ${current.trimStart()}` : '';
    return `/${insert.text}${rest || ' '}`;
  }
  if (insert.append) return `${current}${current && !/\s$/.test(current) ? ' ' : ''}${insert.text}`;
  return insert.text;
}

export function Composer() {
  const sessionId = useApp((s) => s.session.id);
  const temporary = useApp((s) => !!s.session.temporary);
  const [text, setTextState] = useState(() => loadDraft(app.state.session.id, !!app.state.session.temporary));
  const sessionRef = useRef({ id: sessionId, temporary });
  sessionRef.current = { id: sessionId, temporary };
  const setText: typeof setTextState = (v) =>
    setTextState((cur) => {
      const next = typeof v === 'function' ? v(cur) : v;
      saveDraft(sessionRef.current.id, next, sessionRef.current.temporary);
      return next;
    });
  const [images, setImages] = useState<string[]>([]);
  const [sel, setSel] = useState(0);
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState<string | null>(null);
  const [dragOver, setDragOver] = useState(false);
  const [atts, setAtts] = useState<PendingAttachment[]>([]);
  /** Senden wurde gedrückt, während Anhänge noch gelesen werden */
  const [queued, setQueued] = useState<{ later: boolean; session: string } | null>(null);
  const attsRef = useRef(atts);
  attsRef.current = atts;
  const nextAttId = useRef(1);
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
  const ocr = useApp((s) => !!(s.config?.features as { ocr?: boolean } | undefined)?.ocr);
  const contextWindow = useApp((s) => s.session.contextWindow);
  const turns = useApp((s) => s.session.turns);
  const promptHistory = useMemo(() => turns.map((t) => t.text.trim()).filter(Boolean), [turns]);
  /** -1 = eigener Entwurf; >= 0 = Index in promptHistory beim Blättern mit ↑/↓ */
  const historyIdx = useRef(-1);
  const savedBeforeHistory = useRef('');
  const anyPending = atts.some((a) => a.pending);
  const readyCount = atts.filter((a) => a.result).length;
  const canSend = !!text.trim() || images.length > 0 || readyCount > 0;

  useEffect(() => {
    if (!insert) return;
    app.consumeComposerInsert(insert.nonce);
    let next = insert.text;
    setText((cur) => {
      next = applyComposerInsert(cur, insert);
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

  /** Entscheidung über das Senden; `madeIn`: Sitzung des wartenden Sendens bzw. der Anhänge */
  function decide(madeIn: string | null) {
    return decideSend({
      text,
      images: images.length,
      ready: readyCount,
      failed: atts.filter((a) => a.error).length,
      pending: atts.filter((a) => a.pending).length,
      madeIn: madeIn ?? atts[0]?.session ?? null,
      session: sessionId,
    });
  }

  function submit(later = false) {
    const d = decide(null);
    if (d === 'wait') setQueued({ later, session: sessionId });
    else if (d === 'warn-failed') app.toast(FAILED_ATTACHMENT_WARNING, 'warning');
    else if (d === 'stale') clearAttachments();
    else if (d === 'send') sendNow(later);
  }

  function clearAttachments() {
    setAtts([]);
    setQueued(null);
  }

  function sendNow(later: boolean) {
    const ready = atts.flatMap((a) => (a.result ? [a.result] : []));
    // Befehl oder #-Notiz mit Anhang/Bild: nicht senden, Eingabe und Anhänge bleiben stehen
    if ((ready.length || images.length) && app.commandKindOf(text)) {
      app.toast(COMMAND_WITH_ATTACHMENT_WARNING, 'warning');
      return;
    }
    let attachments = ready;
    if (ready.length) {
      const budget = budgetAttachments(ready, contextWindow);
      attachments = budget.list;
      for (const name of budget.cut) app.toast(truncatedMessage(name), 'info');
    }
    void app.submit(text, images, { later, attachments });
    clearDraft(sessionId);
    historyIdx.current = -1;
    savedBeforeHistory.current = '';
    setTextState('');
    setImages([]);
    setAtts([]);
    setCaret(0);
  }

  // Sitzungswechsel: Entwurf der gewählten Sitzung laden, Anhänge der alten Sitzung verwerfen
  const lastSessionRef = useRef(sessionId);
  useEffect(() => {
    if (lastSessionRef.current !== sessionId) {
      lastSessionRef.current = sessionId;
      historyIdx.current = -1;
      savedBeforeHistory.current = '';
      const nextDraft = loadDraft(sessionId, temporary);
      setTextState(nextDraft);
      setCaret(nextDraft.length);
    }
    clearAttachments();
  }, [sessionId, temporary]);

  useEffect(() => {
    if (!queued || anyPending) return;
    setQueued(null);
    const d = decide(queued.session);
    if (d === 'warn-failed') app.toast(FAILED_ATTACHMENT_WARNING, 'warning');
    else if (d === 'stale') clearAttachments();
    else if (d === 'send') sendNow(queued.later);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [queued, anyPending]);

  const hasFiles = atts.length > 0 || images.length > 0;
  useEffect(() => {
    app.composerHasFiles = hasFiles;
    return () => {
      app.composerHasFiles = false;
    };
  }, [hasFiles]);

  function updateAtt(id: number, patch: Partial<PendingAttachment>) {
    setAtts((l) => l.map((a) => (a.id === id ? { ...a, ...patch } : a)));
  }

  async function readAttachment(id: number, file: File) {
    let data: ArrayBuffer;
    try {
      data = await file.arrayBuffer();
    } catch {
      updateAtt(id, { pending: false, error: `„${file.name}“ lässt sich nicht lesen.` });
      return;
    }
    try {
      const r = await app.feature.call('extractUpload', { name: file.name, data }, [data]);
      if (!attsRef.current.some((a) => a.id === id)) return;
      updateAtt(id, { pending: false, kind: r.kind, result: { name: file.name, kind: r.kind, text: r.text, truncated: r.truncated } });
      app.toast(r.truncated ? truncatedMessage(file.name) : attachedMessage(file.name, r), 'info');
    } catch (e) {
      updateAtt(id, { pending: false, error: (e as Error).message || `„${file.name}“ lässt sich nicht lesen.` });
    }
  }

  /** Fremddateien anhängen: Text wird im Worker gewonnen, nie über den Namen im Ordner gesucht */
  function addAttachments(files: File[]) {
    let count = attsRef.current.filter((a) => !a.error).length;
    const added: PendingAttachment[] = [];
    for (const f of files) {
      if (f.type.startsWith('image/') && !vision && !ocr) {
        app.toast('Das gewählte Modell kann keine Bilder sehen, und auf diesem Server ist keine Texterkennung eingerichtet. Lege das Bild in deinen Ordner oder wähle ein Modell mit Bildverständnis.', 'warning');
        continue;
      }
      const problem = checkAttachable(f, count);
      if (problem) {
        app.toast(problem, 'warning');
        if (count >= ATTACH_LIMITS.maxCount) break;
        continue;
      }
      count++;
      const item: PendingAttachment = { id: nextAttId.current++, name: f.name, pending: true, session: sessionId };
      added.push(item);
      void readAttachment(item.id, f);
    }
    if (added.length) setAtts((l) => [...l, ...added]);
  }

  /** Bilder gehen bei Modellen mit Bildverständnis als Bild mit, alles andere als Anhang */
  function addFiles(files: File[]) {
    const imgs = vision ? files.filter((f) => f.type.startsWith('image/')) : [];
    const rest = files.filter((f) => !imgs.includes(f));
    if (imgs.length) void addImageFiles(imgs);
    if (rest.length) addAttachments(rest);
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
    if (!showCompletion && promptHistory.length && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
      const el = e.currentTarget;
      if (e.key === 'ArrowUp' && el.selectionStart === el.selectionEnd) {
        const onFirstLine = !text.slice(0, el.selectionStart).includes('\n');
        if ((text === '' || historyIdx.current >= 0) && onFirstLine) {
          e.preventDefault();
          if (historyIdx.current < 0) {
            savedBeforeHistory.current = text;
            historyIdx.current = promptHistory.length - 1;
          } else if (historyIdx.current > 0) {
            historyIdx.current -= 1;
          }
          const next = promptHistory[historyIdx.current]!;
          setText(next);
          pendingCaret.current = next.length;
          setCaret(next.length);
          return;
        }
      }
      if (e.key === 'ArrowDown' && historyIdx.current >= 0 && el.selectionStart === el.selectionEnd) {
        const onLastLine = !text.slice(el.selectionStart).includes('\n');
        if (onLastLine) {
          e.preventDefault();
          let next: string;
          if (historyIdx.current < promptHistory.length - 1) {
            historyIdx.current += 1;
            next = promptHistory[historyIdx.current]!;
          } else {
            historyIdx.current = -1;
            next = savedBeforeHistory.current;
          }
          setText(next);
          pendingCaret.current = next.length;
          setCaret(next.length);
          return;
        }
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
    if (!files.length) return;
    // Eingefügte Dateien haben kein Handle: Bilder wie bisher, alles andere als Anhang
    e.preventDefault();
    addFiles(files);
  }

  function insertMentions(paths: string[]) {
    if (!paths.length) return;
    let caretAt = 0;
    const sel = ta.current?.selectionStart;
    setText((cur) => {
      const pos = Math.min(sel ?? cur.length, cur.length);
      const pre = cur.slice(0, pos);
      const add = `${pre && !/\s$/.test(pre) ? ' ' : ''}${paths.map(mentionFor).join(' ')} `;
      caretAt = pos + add.length;
      return pre + add + cur.slice(pos);
    });
    requestAnimationFrame(() => {
      ta.current?.focus();
      ta.current?.setSelectionRange(caretAt, caretAt);
      setCaret(caretAt);
    });
  }

  /** Eingebundene native Ordner mit ihren Handles (für die Herkunftsprüfung) */
  function folderRoots(): FolderRoot[] {
    const s = app.state;
    return s.folders
      .filter((f) => f.kind === 'native')
      .flatMap((f) => {
        const recent = s.recent.find((r) => r.id === f.id);
        return recent ? [{ name: f.name, handle: recent.handle }] : [];
      });
  }

  async function handleDropped(entries: DroppedEntry[]) {
    const imgs: File[] = [];
    const rest: DroppedEntry[] = [];
    for (const en of entries) {
      if (vision && en.file?.type.startsWith('image/')) imgs.push(en.file);
      else rest.push(en);
    }
    if (imgs.length) void addImageFiles(imgs);
    if (!rest.length) return;
    const droppedIn = app.state.session.id;
    const origins = await resolveDropped(rest, folderRoots(), { prefixed: app.state.folders.length > 1 });
    // Sitzung während der Prüfung gewechselt: nichts in die neue Sitzung übernehmen
    if (app.state.session.id !== droppedIn) return;
    const mentions: string[] = [];
    const files: File[] = [];
    for (const o of origins) {
      if (o.kind === 'mention') mentions.push(o.path);
      else if (o.kind === 'attachment') files.push(o.file);
      else app.toast(o.reason, 'warning');
    }
    insertMentions(mentions);
    if (files.length) addAttachments(files);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setDragOver(false);
    const internal = e.dataTransfer.getData('application/x-bh-path');
    if (internal) {
      insertMentions([internal]);
      return;
    }
    // Synchron, solange das Drop-Ereignis läuft: danach liefert DataTransfer keine Einträge mehr
    const entries = captureDropped(e.dataTransfer);
    void handleDropped(entries);
  }

  return (
    <div className="composer-wrap" data-tour="eingabe">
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
        <OfficeContextChip />
        <AttachmentChips items={atts} onRemove={(i) => setAtts((l) => l.filter((_, k) => k !== i))} />
        <textarea
          ref={ta}
          value={text}
          rows={1}
          aria-label="Nachricht an den Assistenten"
          placeholder={hasFolder ? 'Was soll ich tun? @ für Dateien, / für Befehle' : 'Was soll ich tun? / für Befehle'}
          onChange={(e) => {
            historyIdx.current = -1;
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
            <button
              type="button"
              className="quiet-btn"
              title="Slash-Befehle und Skills anzeigen"
              onClick={() => {
                historyIdx.current = -1;
                setDismissed(null);
                const next = text.startsWith('/') ? text : `/${text.trimStart()}`;
                setText(next);
                setCaret(1);
                requestAnimationFrame(() => {
                  ta.current?.focus();
                  ta.current?.setSelectionRange(1, 1);
                });
              }}
            >
              <Command size={15} aria-hidden /> Befehle
            </button>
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
              <Paperclip size={16} aria-hidden /> Anhängen
            </button>
            <input
              ref={fileInput}
              type="file"
              multiple
              hidden
              onChange={(e) => {
                addFiles([...(e.target.files ?? [])]);
                e.target.value = '';
              }}
            />
          </div>
          {queued && anyPending ? (
            <span className="composer-hint" role="status">
              Wird gesendet, sobald die Anhänge gelesen sind.
            </span>
          ) : text.trim().startsWith('#') && !text.trim().startsWith('##') && !atts.length ? (
            <span className="composer-hint">
              <Notebook size={14} aria-hidden /> Wird als Notiz ins Gedächtnis übernommen
            </span>
          ) : running && text.trim() ? (
            <span className="composer-hint">Enter: einsteuern · Strg+Enter: nach Abschluss senden</span>
          ) : null}
          {running && !text.trim() && !images.length && !atts.length ? (
            <button type="button" className="send-btn is-stop" onClick={() => app.abort()} aria-label="Abbrechen (Esc)" title="Abbrechen (Esc)">
              <Stop size={18} />
            </button>
          ) : (
            <button type="button" className="send-btn" onClick={() => submit()} disabled={!canSend && !anyPending} aria-label={running ? 'Einsteuern (Enter)' : 'Senden (Enter)'} title={running ? 'Einsteuern (Enter)' : 'Senden (Enter)'}>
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
