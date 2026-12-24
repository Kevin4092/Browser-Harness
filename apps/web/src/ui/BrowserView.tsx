/**
 * Reiter „Browser“: Livebild auf einer Zeichenfläche, Maus und Tastatur gehen an den Browser auf dem
 * Server. Text kommt über ein verstecktes Eingabefeld, damit Umlaute, Tottasten und IME funktionieren.
 */
import { ArrowClockwise, ArrowLeft, ArrowRight, DownloadSimple, FolderPlus, Plus, Power, UploadSimple, X } from '@phosphor-icons/react';
import type { BrowserInput } from '@bh/model-client';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { app } from '../state/app';
import { viewSize } from '../state/server-browser';
import { AgentPointer } from './AgentPointer';
import { useApp } from './hooks';

const IS_MAC = typeof navigator !== 'undefined' && /Mac|iPhone|iPad/.test(navigator.platform);

type Mods = { altKey: boolean; ctrlKey: boolean; metaKey: boolean; shiftKey: boolean };
/** Der Browser auf dem Server läuft unter Linux: die Befehlstaste eines Mac wirkt dort als Strg */
const modifiers = (e: Mods) => (e.altKey ? 1 : 0) | (e.ctrlKey || (IS_MAC && e.metaKey) ? 2 : 0) | (!IS_MAC && e.metaKey ? 4 : 0) | (e.shiftKey ? 8 : 0);
const BUTTONS = ['left', 'middle', 'right'] as const;

export function BrowserView() {
  const browser = app.serverBrowser;
  const state = useApp((s) => s.browser);
  const hasFolder = useApp((s) => s.folders.length > 0);
  const running = useApp((s) => s.live.running);
  const stage = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const keys = useRef<HTMLTextAreaElement>(null);
  const uploadInput = useRef<HTMLInputElement>(null);
  const escapedAt = useRef(0);
  const composing = useRef(false);
  const [size, setSize] = useState({ width: 0, scale: 1, height: 0 });
  const tab = state.tabs.find((t) => t.id === state.active);

  // Schon laufende Sitzung zeigen; beim Verlassen nicht weiter übertragen
  useEffect(() => {
    void browser.refresh();
    return () => browser.hide();
  }, [browser]);
  useEffect(() => {
    if (state.status !== 'empty' || !running) return;
    const timer = setInterval(() => void browser.refresh(), 1500);
    return () => clearInterval(timer);
  }, [browser, state.status, running]);

  useEffect(() => {
    const el = stage.current;
    if (!el) return;
    let timer: ReturnType<typeof setTimeout>;
    const measure = () => {
      if (!el.clientWidth || !el.clientHeight) return;
      const v = viewSize(el.clientWidth, el.clientHeight);
      setSize({ width: el.clientWidth, height: el.clientHeight, scale: v.scale });
      browser.resize(v.width, v.height);
    };
    measure();
    const observer = new ResizeObserver(() => {
      clearTimeout(timer);
      timer = setTimeout(measure, 200);
    });
    observer.observe(el);
    return () => {
      observer.disconnect();
      clearTimeout(timer);
    };
  }, [browser]);

  useEffect(
    () =>
      browser.attach(async (blob) => {
        const target = canvas.current;
        if (!target) return;
        const image = await createImageBitmap(blob);
        if (target.width !== image.width || target.height !== image.height) {
          target.width = image.width;
          target.height = image.height;
        }
        target.getContext('2d')!.drawImage(image, 0, 0);
        image.close();
      }),
    [browser],
  );

  /** Koordinaten der Seite im Browser */
  const at = (e: { clientX: number; clientY: number }) => {
    const r = canvas.current!.getBoundingClientRect();
    return { x: Math.round(((e.clientX - r.left) / r.width) * state.viewport.width), y: Math.round(((e.clientY - r.top) / r.height) * state.viewport.height) };
  };

  // Das Rad muss die Seite dort scrollen, nicht den Seitenbereich (deshalb nicht passiv)
  const viewport = state.viewport;
  useEffect(() => {
    const el = canvas.current;
    if (!el) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault();
      const unit = e.deltaMode === 1 ? 32 : e.deltaMode === 2 ? viewport.height : 1;
      const clamp = (v: number) => Math.max(-5000, Math.min(5000, v * unit));
      browser.send({ type: 'wheel', ...at(e), dx: clamp(e.deltaX), dy: clamp(e.deltaY), modifiers: modifiers(e) });
    };
    el.addEventListener('wheel', wheel, { passive: false });
    return () => el.removeEventListener('wheel', wheel);
  }, [browser, viewport.width, viewport.height]);

  const mouse = (e: React.PointerEvent, action: 'move' | 'down' | 'up') => {
    const button = action === 'move' ? (e.buttons & 1 ? 'left' : 'none') : BUTTONS[e.button];
    if (!button) return;
    browser.send({ type: 'mouse', action, ...at(e), button, buttons: e.buttons, clickCount: action === 'move' ? 0 : Math.min(3, Math.max(1, e.detail || clicks.current)), modifiers: modifiers(e) });
  };
  // Zeigerereignisse zählen Mehrfachklicks nicht selbst
  const clicks = useRef(1);
  const lastDown = useRef({ t: 0, x: 0, y: 0 });
  const onDown = (e: React.PointerEvent) => {
    e.preventDefault();
    keys.current?.focus({ preventScroll: true });
    canvas.current?.setPointerCapture(e.pointerId);
    const p = at(e);
    const l = lastDown.current;
    clicks.current = e.timeStamp - l.t < 400 && Math.abs(p.x - l.x) < 5 && Math.abs(p.y - l.y) < 5 ? (clicks.current % 3) + 1 : 1;
    lastDown.current = { t: e.timeStamp, ...p };
    mouse(e, 'down');
  };

  const sendKey = (action: 'down' | 'up', e: React.KeyboardEvent, text?: string) =>
    browser.send({ type: 'key', action, key: e.key, code: e.code, keyCode: e.keyCode & 255, modifiers: text ? modifiers(e) & 8 : modifiers(e), ...(text ? { text } : {}) } as BrowserInput);

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    e.stopPropagation();
    if (e.nativeEvent.isComposing || e.key === 'Dead' || e.key === 'Process') return;
    // Zweimal Escape verlässt die Seite wieder, sonst käme man mit der Tastatur nicht heraus
    if (e.key === 'Escape') {
      if (e.timeStamp - escapedAt.current < 600) {
        e.preventDefault();
        document.getElementById('browser-address')?.focus();
        return;
      }
      escapedAt.current = e.timeStamp;
    }
    const altGr = e.getModifierState('AltGraph');
    const mod = !altGr && (e.ctrlKey || e.metaKey);
    // Bei Tastaturen ohne lateinische Buchstaben (kyrillisch, griechisch) zählt der Tastencode
    const k = /^[a-z]$/i.test(e.key) ? e.key.toLowerCase() : String.fromCharCode(e.keyCode).toLowerCase();
    const shiftOnly = e.shiftKey && !mod && !e.altKey;
    // Einfügen, Kopieren und Ausschneiden laufen über die Zwischenablage dieses Rechners
    if ((mod && !e.altKey && k === 'v') || (shiftOnly && e.key === 'Insert') || e.key === 'Paste') return;
    const cut = (mod && !e.altKey && k === 'x') || (shiftOnly && e.key === 'Delete') || e.key === 'Cut';
    if (cut || (mod && !e.altKey && (k === 'c' || e.key === 'Insert')) || e.key === 'Copy') {
      e.preventDefault();
      void copy(cut);
      return;
    }
    e.preventDefault();
    if (e.key.length === 1 && (altGr || (!mod && !e.altKey))) sendKey('down', e, e.key);
    else sendKey('down', e);
  };

  const onKeyUp = (e: React.KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Dead' || e.key === 'Process') return;
    sendKey('up', e);
  };

  /** Was im Textfeld landet (IME, Tottasten, Bildschirmtastatur), geht als Text weiter */
  const flushText = () => {
    const el = keys.current!;
    if (composing.current || !el.value) return;
    browser.send({ type: 'text', text: el.value.slice(0, 10_000) });
    el.value = '';
  };

  const onPaste = (e: React.ClipboardEvent) => {
    e.preventDefault();
    const text = e.clipboardData.getData('text/plain').slice(0, 200_000);
    const html = e.clipboardData.getData('text/html');
    if (text || html) browser.send({ type: 'paste', text, ...(html && html.length <= 500_000 ? { html } : {}) });
  };

  const copy = async (cut: boolean) => {
    const answer = browser.copy(cut);
    try {
      // Der Zugriff auf die Zwischenablage muss noch im Tastendruck beginnen, der Inhalt darf später kommen
      await navigator.clipboard.write([
        new ClipboardItem({
          'text/plain': answer.then((c) => new Blob([c.text], { type: 'text/plain' })),
          'text/html': answer.then((c) => new Blob([c.html || c.text.replace(/&/g, '&amp;').replace(/</g, '&lt;')], { type: 'text/html' })),
        }),
      ]);
    } catch {
      app.toast('Kopieren nicht möglich: Der Zugriff auf die Zwischenablage wurde verweigert.', 'warning');
    }
  };

  const ready = state.status === 'ready' && state.tabs.length > 0;
  const blank = ready && tab?.url === 'about:blank' && !tab.loading && !tab.blocked;

  return (
    <div className="browser">
      <div className="browser-tabs">
        <div className="browser-tablist" role="group" aria-label="Tabs im Browser">
          {state.tabs.map((t) => (
            <span key={t.id} className={`browser-tab${t.id === state.active ? ' is-active' : ''}`}>
              <button type="button" aria-pressed={t.id === state.active} className="browser-tab-name" title={t.url} onClick={() => browser.send({ type: 'activate', tab: t.id })}>
                {t.title || (t.url === 'about:blank' ? 'Neuer Tab' : t.url)}
              </button>
              <button type="button" className="icon-btn" aria-label={`Tab „${t.title || 'ohne Titel'}“ schließen`} onClick={() => browser.send({ type: 'closeTab', tab: t.id })}>
                <X size={12} />
              </button>
            </span>
          ))}
          {state.status === 'ready' && (
            <button type="button" className="icon-btn" aria-label="Neuer Tab" onClick={() => browser.send({ type: 'newTab' })}>
              <Plus size={14} />
            </button>
          )}
        </div>
      </div>
      <div className="browser-bar">
        <button type="button" className="icon-btn" aria-label="Zurück" disabled={!tab?.canGoBack} onClick={() => browser.send({ type: 'back' })}>
          <ArrowLeft size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label="Vor" disabled={!tab?.canGoForward} onClick={() => browser.send({ type: 'forward' })}>
          <ArrowRight size={16} />
        </button>
        <button type="button" className="icon-btn" aria-label={tab?.loading ? 'Laden abbrechen' : 'Neu laden'} disabled={!tab} onClick={() => browser.send({ type: tab?.loading ? 'stop' : 'reload' })}>
          {tab?.loading ? <X size={16} /> : <ArrowClockwise size={16} />}
        </button>
        <Address url={tab?.url ?? ''} onGo={(url) => void browser.navigate(url).then(() => keys.current?.focus({ preventScroll: true }))} />
        {state.status !== 'empty' && state.status !== 'ended' && (
          <button type="button" className="quiet-btn" title="Browser beenden: Anmeldungen und Cookies werden gelöscht" onClick={() => void browser.end()}>
            <Power size={15} aria-hidden /> Beenden
          </button>
        )}
      </div>
      {tab && (
        <label className={`browser-share${tab.shared ? ' is-on' : ''}`}>
          <input type="checkbox" role="switch" checked={tab.shared} onChange={(e) => browser.send({ type: 'share', tab: tab.id, shared: e.target.checked })} />
          Für den Agenten freigegeben
          {tab.shared && tab.paused && <span className="browser-paused">pausiert, solange ein Anmeldefeld zu sehen ist</span>}
        </label>
      )}
      {state.fileChooser && (
        <div className="browser-transfer" role="region" aria-label="Datei hochladen">
          <UploadSimple size={15} aria-hidden />
          <span className="browser-transfer-text">
            Die Seite erwartet {state.fileChooser.multiple ? 'Dateien' : 'eine Datei'} (max. 15 MB).
          </span>
          <input
            ref={uploadInput}
            type="file"
            hidden
            multiple={state.fileChooser.multiple}
            onChange={(e) => {
              if (e.target.files?.length) void browser.uploadFiles(e.target.files);
              e.target.value = '';
            }}
          />
          <button type="button" className="btn btn-sm" onClick={() => uploadInput.current?.click()}>
            Datei auswählen
          </button>
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => browser.dismissFileChooser()}>
            <X size={13} />
          </button>
        </div>
      )}
      {state.downloads[0] && (
        <div className="browser-transfer" role="region" aria-label="Heruntergeladene Datei">
          <DownloadSimple size={15} aria-hidden />
          <span className="browser-transfer-text" title={state.downloads[0].filename}>
            <strong>{state.downloads[0].filename}</strong> ({formatTransferSize(state.downloads[0].size)})
          </span>
          <button type="button" className="btn btn-sm" onClick={() => void app.saveBrowserDownload(state.downloads[0]!, false)}>
            Herunterladen
          </button>
          {hasFolder && (
            <button type="button" className="btn btn-sm" onClick={() => void app.saveBrowserDownload(state.downloads[0]!, true)}>
              <FolderPlus size={14} aria-hidden /> In Ordner
            </button>
          )}
          <button type="button" className="icon-btn" aria-label="Schließen" onClick={() => browser.dismissDownload(state.downloads[0]!.id)}>
            <X size={13} />
          </button>
        </div>
      )}
      <div className={`browser-stage${running && tab?.shared ? ' is-agent' : ''}`} ref={stage}>
        <canvas
          ref={canvas}
          className={ready ? '' : 'is-hidden'}
          style={{ width: size.width || undefined, height: state.viewport.height * size.scale || undefined, cursor: state.cursor }}
          role="img"
          aria-label={tab ? `Bild der Seite „${tab.title}“` : 'Bild der Seite'}
          onPointerDown={onDown}
          onPointerMove={(e) => mouse(e, 'move')}
          onPointerUp={(e) => mouse(e, 'up')}
          onContextMenu={(e) => e.preventDefault()}
        />
        <textarea
          ref={keys}
          className="browser-keys"
          aria-label="Tastatureingabe für die Seite im Browser. Zweimal Escape verlässt die Seite."
          autoCapitalize="off"
          autoComplete="off"
          spellCheck={false}
          tabIndex={ready ? 0 : -1}
          onKeyDown={onKeyDown}
          onKeyUp={onKeyUp}
          onPaste={onPaste}
          onInput={flushText}
          onCompositionStart={() => (composing.current = true)}
          onCompositionEnd={() => {
            composing.current = false;
            flushText();
          }}
        />
        {ready && <AgentPointer pointer={state.pointer?.tab === state.active ? state.pointer : undefined} scale={size.scale} active={state.agentBusy || running} />}
        {state.agentBusy && <p className="browser-agent" role="status">Der Agent arbeitet auf dieser Seite …</p>}
        {state.hint && <p className="browser-hint" role="status">{state.hint}</p>}
        {tab?.loading && <div className="browser-loading" role="progressbar" aria-label="Seite lädt" />}
        {(state.status === 'empty' || (state.status === 'ready' && !state.tabs.length)) && (
          <div className="browser-overlay">
            <p>Noch keine Seite geöffnet.</p>
            <p className="quiet small">Gib oben eine Adresse ein oder bitte mich, eine Seite zu öffnen. Dieser Browser läuft auf dem Server der Firma; anmelden musst du dich darin selbst.</p>
          </div>
        )}
        {blank && (
          <div className="browser-overlay">
            <p className="quiet">Gib oben eine Adresse ein.</p>
          </div>
        )}
        {state.status === 'connecting' && (
          <div className="browser-overlay" role="status">
            <p>Der Browser wird geladen …</p>
          </div>
        )}
        {(state.status === 'disconnected' || state.status === 'busy' || state.status === 'ended') && (
          <div className="browser-overlay" role="alert">
            <p>{state.message}</p>
            <button type="button" className="btn" onClick={() => void browser.start()}>
              {state.status === 'ended' ? 'Neu starten' : state.status === 'busy' ? 'Erneut versuchen' : 'Neu verbinden'}
            </button>
          </div>
        )}
        {ready && tab?.blocked && (
          <div className="browser-overlay" role="alert">
            <p>Die Adresse {tab.blocked} ist nicht freigegeben.</p>
            <p className="quiet small">Wenn du sie brauchst, bitte die IT, sie in die Freigabeliste aufzunehmen.</p>
          </div>
        )}
        {state.dialog && <Dialog key={state.dialog.message} />}
      </div>
    </div>
  );
}

const formatTransferSize = (n: number) => (n < 1024 ? `${n} B` : n < 1024 * 1024 ? `${(n / 1024).toFixed(1).replace('.', ',')} KB` : `${(n / (1024 * 1024)).toFixed(1).replace('.', ',')} MB`);

function Address({ url, onGo }: { url: string; onGo(url: string): void }) {
  const shown = url === 'about:blank' ? '' : url;
  const [value, setValue] = useState(shown);
  const editing = useRef(false);
  useEffect(() => {
    if (!editing.current) setValue(shown);
  }, [shown]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (!value.trim()) return;
    editing.current = false;
    onGo(value.trim());
  };
  return (
    <form className="browser-address" onSubmit={submit}>
      <input
        id="browser-address"
        type="text"
        inputMode="url"
        aria-label="Adresse"
        placeholder="Adresse eingeben"
        value={value}
        onFocus={(e) => e.target.select()}
        // Beim ersten Klick bleibt alles markiert, wie in einer Adresszeile üblich
        onMouseDown={(e) => {
          const input = e.currentTarget;
          if (document.activeElement === input) return;
          e.preventDefault();
          input.focus();
        }}
        onChange={(e) => {
          editing.current = true;
          setValue(e.target.value);
        }}
        onBlur={() => (editing.current = false)}
      />
    </form>
  );
}

/** Meldung der Seite (alert, confirm, prompt, Verlassen-Warnung): beantwortet nur der Nutzer */
function Dialog() {
  const dialog = useApp((s) => s.browser.dialog)!;
  const [text, setText] = useState(dialog.defaultPrompt ?? '');
  const answer = (accept: boolean) => app.serverBrowser.send({ type: 'dialog', accept, ...(dialog.type === 'prompt' ? { text } : {}) });
  return (
    <form
      className="browser-overlay"
      role="alertdialog"
      aria-label="Meldung der Seite"
      onSubmit={(e) => {
        e.preventDefault();
        answer(true);
      }}
    >
      <p className="quiet small">Die Seite meldet:</p>
      <p>{dialog.type === 'beforeunload' ? 'Die Seite verlassen? Nicht gespeicherte Änderungen gehen verloren.' : dialog.message}</p>
      {dialog.type === 'prompt' && <input autoFocus aria-label="Antwort" value={text} onChange={(e) => setText(e.target.value)} />}
      <div className="prompt-actions">
        <button type="submit" className="btn btn-primary" autoFocus={dialog.type !== 'prompt'}>
          {dialog.type === 'beforeunload' ? 'Verlassen' : 'OK'}
        </button>
        {dialog.type !== 'alert' && (
          <button type="button" className="btn btn-quiet" onClick={() => answer(false)}>
            {dialog.type === 'beforeunload' ? 'Bleiben' : 'Abbrechen'}
          </button>
        )}
      </div>
    </form>
  );
}
