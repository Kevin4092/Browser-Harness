import { parseCitations, type SessionState, type SourceRef, sourcesForTurn } from '@bh/agent-core';
import {
  ArrowBendDownRight,
  ArrowCounterClockwise,
  ArrowDown,
  ArrowUp,
  ArrowsClockwise,
  BookmarkSimple,
  Books,
  CaretLeft,
  CaretRight,
  Copy,
  FileText,
  GitBranch,
  Globe,
  Lightning,
  MagnifyingGlass,
  PencilSimple,
  Plug,
  SpeakerHigh,
  StopCircle,
  X,
} from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { app } from '../state/app';
import { buildConversation, type ConvItem } from '../state/conversation';
import { clearHighlights, highlightMatches } from '../state/features/chat-search';
import { copyRichText, stripCitations } from '../state/features/markdown-copy';
import { useApp } from './hooks';
import { type CiteResolver, Markdown, renderMarkdown } from './Markdown';
import { numberSources, sourceKey as keyOf } from '../state/sources';
import { speak, stopSpeaking, useSpeakingId, useSpeechMode } from './speech';
import { ToolGroup } from './ToolRows';
import { AttachmentChips } from './features/AttachmentChips';
import { FeedbackButtons } from './features/FeedbackButtons';
import { ImportedMessage } from './features/ImportedMessage';
import { SaveMenu } from './features/SaveMenu';

export function Conversation({ searchOpen = false, onCloseSearch }: { searchOpen?: boolean; onCloseSearch?: () => void }) {
  const session = useApp((s) => s.session);
  const live = useApp((s) => s.live);
  const notices = useApp((s) => s.notices);
  const knowledgeOk = useApp((s) => s.knowledge.status === 'ready');
  const items = useMemo(() => buildConversation(session, live, notices), [session, live, notices]);
  const scroller = useRef<HTMLDivElement>(null);
  const innerRef = useRef<HTMLDivElement>(null);
  const searchInputRef = useRef<HTMLInputElement>(null);
  const hitsRef = useRef<HTMLElement[]>([]);
  const stick = useRef(true);
  const [farUp, setFarUp] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [hitCount, setHitCount] = useState(0);
  const [hitIndex, setHitIndex] = useState(0);
  /** Nur Scrollen durch den Nutzer entscheidet, ob wir unten „kleben“ (nicht Layoutänderungen) */
  const userInput = useRef(0);

  useEffect(() => {
    if (searchOpen) {
      requestAnimationFrame(() => {
        searchInputRef.current?.focus();
        searchInputRef.current?.select();
      });
    } else {
      setSearchQuery('');
      setHitCount(0);
      setHitIndex(0);
      hitsRef.current = [];
      if (innerRef.current) clearHighlights(innerRef.current);
    }
  }, [searchOpen]);

  const focusHit = useCallback((idx: number) => {
    const hits = hitsRef.current;
    if (!hits.length) return;
    const safe = ((idx % hits.length) + hits.length) % hits.length;
    for (const h of hits) h.classList.remove('is-current');
    const target = hits[safe]!;
    target.classList.add('is-current');
    setHitIndex(safe);
    stick.current = false;
    target.scrollIntoView({ block: 'center', behavior: 'smooth' });
  }, []);

  useEffect(() => {
    const root = innerRef.current;
    if (!root) return;
    if (!searchOpen || !searchQuery.trim()) {
      clearHighlights(root);
      hitsRef.current = [];
      setHitCount(0);
      setHitIndex(0);
      return;
    }
    const hits = highlightMatches(root, searchQuery);
    hitsRef.current = hits;
    setHitCount(hits.length);
    if (hits.length) focusHit(0);
    else setHitIndex(0);
    return () => clearHighlights(root);
  }, [searchOpen, searchQuery, items, focusHit]);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) {
      el.scrollTop = el.scrollHeight;
      setFarUp(false);
    }
  }, [items]);

  useEffect(() => {
    stick.current = true;
    setFarUp(false);
    const el = scroller.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [session.id]);

  useEffect(() => {
    const el = scroller.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);

  const markInput = () => (userInput.current = Date.now());
  const jumpBottom = () => {
    const el = scroller.current;
    stick.current = true;
    setFarUp(false);
    el?.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  };

  return (
    <div
      className="conversation"
      ref={scroller}
      onWheel={markInput}
      onTouchMove={markInput}
      onPointerDown={markInput}
      onKeyDown={markInput}
      onScroll={(e) => {
        if (Date.now() - userInput.current > 1000) return;
        const el = e.currentTarget;
        const dist = el.scrollHeight - el.scrollTop - el.clientHeight;
        stick.current = dist < 80;
        setFarUp(dist > 220);
      }}
    >
      {searchOpen && (
        <div className="chat-search" role="search" aria-label="Im Gespräch suchen">
          <MagnifyingGlass size={15} aria-hidden className="chat-search-icon" />
          <input
            ref={searchInputRef}
            type="text"
            placeholder="Im Gespräch suchen …"
            aria-label="Suchbegriff im Gespräch"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') {
                e.preventDefault();
                e.stopPropagation();
                onCloseSearch?.();
              } else if (e.key === 'Enter' && hitCount > 0) {
                e.preventDefault();
                focusHit(hitIndex + (e.shiftKey ? -1 : 1));
              }
            }}
          />
          {searchQuery.trim() && (
            <span className="chat-search-count" role="status">
              {hitCount ? `${hitIndex + 1} / ${hitCount}` : 'Keine Treffer'}
            </span>
          )}
          <button type="button" className="icon-btn" aria-label="Voriger Treffer" title="Voriger Treffer (Umschalt+Enter)" disabled={!hitCount} onClick={() => focusHit(hitIndex - 1)}>
            <ArrowUp size={14} aria-hidden />
          </button>
          <button type="button" className="icon-btn" aria-label="Nächster Treffer" title="Nächster Treffer (Enter)" disabled={!hitCount} onClick={() => focusHit(hitIndex + 1)}>
            <ArrowDown size={14} aria-hidden />
          </button>
          <button type="button" className="icon-btn" aria-label="Suche schließen" title="Schließen (Esc)" onClick={() => onCloseSearch?.()}>
            <X size={14} aria-hidden />
          </button>
        </div>
      )}
      <div className="conversation-inner" ref={innerRef} role="log" aria-live="polite" aria-relevant="additions">
        {items.map((it) => (
          <Item key={it.key} item={it} knowledgeOk={knowledgeOk} running={live.running} />
        ))}
        {live.running && !live.streamText && !live.streamReasoning && <Working />}
      </div>
      {farUp && (
        <button type="button" className="scroll-bottom" onClick={jumpBottom} aria-label="Zum Ende des Gesprächs springen">
          <ArrowDown size={14} aria-hidden /> Nach unten
        </button>
      )}
    </div>
  );
}

function Working() {
  const live = useApp((s) => s.live);
  const text = live.queuePos ? `In der Warteschlange, Platz ${live.queuePos} …` : live.status ?? 'Arbeitet …';
  return (
    <p className="working" aria-live="polite">
      <span className="working-dot" aria-hidden />
      {text}
    </p>
  );
}

function Item({ item, knowledgeOk, running }: { item: ConvItem; knowledgeOk: boolean; running: boolean }) {
  switch (item.kind) {
    case 'user':
      return <UserMessage item={item} running={running} />;
    case 'assistant':
      return <AssistantMessage item={item} knowledgeOk={knowledgeOk} running={running} />;
    case 'tools':
      return <ToolGroup entries={item.entries} />;
    case 'imported':
      return <ImportedMessage item={item} />;
    case 'summary':
      return (
        <details className="summary">
          <summary>Der bisherige Verlauf wurde zusammengefasst</summary>
          <Markdown text={item.text} />
        </details>
      );
    case 'notice':
      if (item.notice.tone === 'hook')
        return (
          <p className="hook-line">
            <Lightning size={14} aria-hidden /> {item.notice.text}
          </p>
        );
      return (
        <div className={`notice is-${item.notice.tone}`} role={item.notice.tone === 'error' ? 'alert' : undefined}>
          {item.notice.markdown ? <Markdown text={item.notice.text} /> : <p>{item.notice.text}</p>}
          <button type="button" className="icon-btn" aria-label="Hinweis schließen" onClick={() => app.dismissNotice(item.notice.id)}>
            <X size={14} />
          </button>
        </div>
      );
  }
}

function UserMessage({ item, running }: { item: Extract<ConvItem, { kind: 'user' }>; running: boolean }) {
  const { text, images, attachments, turn, steered, version } = item;
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(text);
  if (editing && turn !== undefined) {
    return (
      <form
        className="msg-user is-editing"
        onSubmit={(e) => {
          e.preventDefault();
          setEditing(false);
          void app.editMessage(turn, draft);
        }}
      >
        <textarea
          autoFocus
          aria-label="Nachricht bearbeiten"
          value={draft}
          rows={Math.min(10, Math.max(2, draft.split('\n').length))}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setEditing(false);
            }
            if (e.key === 'Enter' && !e.shiftKey) {
              e.preventDefault();
              setEditing(false);
              void app.editMessage(turn, draft);
            }
          }}
        />
        <div className="msg-edit-actions">
          <button type="submit" className="btn btn-primary" disabled={!draft.trim()}>
            Senden
          </button>
          <button type="button" className="btn btn-quiet" onClick={() => setEditing(false)}>
            Abbrechen
          </button>
        </div>
        <p className="quiet small">Die bisherige Fassung bleibt als Version erhalten.</p>
      </form>
    );
  }
  return (
    <div className={`msg-user${steered ? ' is-steered' : ''}`}>
      {steered && (
        <span className="steer-label">
          <ArrowBendDownRight size={13} aria-hidden /> eingesteuert
        </span>
      )}
      <div className="bubble">
        {images.length > 0 && (
          <div className="msg-images">
            {images.map((src, i) => (
              <img key={i} src={src} alt={`Eingefügtes Bild ${i + 1}`} />
            ))}
          </div>
        )}
        <p>{text}</p>
        {attachments.length > 0 && <AttachmentChips items={attachments} />}
      </div>
      {turn !== undefined && version && (
        <div className="msg-versions">
            <span className="versions" role="group" aria-label={`Version ${version.current} von ${version.total}`}>
              <button type="button" className="icon-btn" aria-label="Vorige Version" disabled={running || version.current <= 1} onClick={() => void app.switchVersion(turn, version.current - 1)}>
                <CaretLeft size={14} />
              </button>
              <span className="version-count">
                {version.current}/{version.total}
              </span>
              <button type="button" className="icon-btn" aria-label="Nächste Version" disabled={running || version.current >= version.total} onClick={() => void app.switchVersion(turn, version.current + 1)}>
                <CaretRight size={14} />
              </button>
            </span>
        </div>
      )}
      {turn !== undefined && (
        <div className="msg-actions">
          <button
            type="button"
            className="quiet-btn"
            disabled={running}
            onClick={() => {
              setDraft(text);
              setEditing(true);
            }}
          >
            <PencilSimple size={14} aria-hidden /> Bearbeiten
          </button>
          <button type="button" className="quiet-btn" disabled={running} onClick={() => app.openDialog({ type: 'rewind', turn, text })}>
            <ArrowCounterClockwise size={14} aria-hidden /> Hierhin zurück
          </button>
          <button type="button" className="quiet-btn" disabled={running} onClick={() => void app.fork(turn, text)}>
            <GitBranch size={14} aria-hidden /> Ab hier abzweigen
          </button>
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ item, knowledgeOk, running }: { item: Extract<ConvItem, { kind: 'assistant' }>; knowledgeOk: boolean; running: boolean }) {
  const { text, reasoning, streaming, turn, lastOfTurn, key } = item;
  const [copied, setCopied] = useState(false);
  const session = useApp((s) => s.session);
  useApp((s) => s.fileIndex);
  const speechMode = useSpeechMode();
  const speaking = useSpeakingId() === key;

  const sources = useMemo(() => {
    if (turn === undefined || !lastOfTurn) return numberSources([], text);
    return numberSources(sourcesForTurn({ turns: session.turns, messages: session.messages } as SessionState, turn), text);
  }, [turn, lastOfTurn, session.turns, session.messages, text]);

  const cite = useCallback<CiteResolver>(
    (raw) => {
      const c = parseCitations(raw)[0];
      if (!c) return null;
      const n = sources.findIndex((s) => keyOf(s) === keyOf(c.source));
      if (n < 0) return null;
      return { n: n + 1, clickable: app.sourceAvailable(c.source), title: c.source.label };
    },
    [sources],
  );

  const onCite = (raw: string) => {
    const c = parseCitations(raw)[0];
    if (c && app.sourceAvailable(c.source)) app.openSource(c.source);
  };

  return (
    <div className={`msg-assistant${streaming ? ' is-streaming' : ''}`} data-msg-key={key}>
      {reasoning && (
        <details className="reasoning" open={streaming && !text ? true : undefined}>
          <summary>Denkprozess</summary>
          <p>{reasoning}</p>
        </details>
      )}
      {text && <Markdown text={text} cite={cite} onCite={onCite} />}
      {!streaming && lastOfTurn && sources.length > 0 && (
        <div className="sources" aria-label="Quellen">
          <span className="sources-label">Quellen</span>
          <ol>
            {sources.map((s, i) => {
              const ok = app.sourceAvailable(s);
              const label = `${s.label}${s.locator && !s.label.includes(s.locator) ? ` · ${s.locator}` : ''}`;
              return (
                <li key={keyOf(s)}>
                  {ok ? (
                    <button type="button" className="source-chip" title={s.ref} onClick={() => app.openSource(s)}>
                      <span className="source-n">{i + 1}</span>
                      <SourceIcon kind={s.kind} />
                      {label}
                    </button>
                  ) : (
                    <span className="source-chip is-static" title={`${s.ref} (nicht verfügbar)`}>
                      <span className="source-n">{i + 1}</span>
                      <SourceIcon kind={s.kind} />
                      {label}
                    </span>
                  )}
                </li>
              );
            })}
          </ol>
        </div>
      )}
      {!streaming && text && (
        <div className="msg-actions">
          <button
            type="button"
            className="quiet-btn"
            title="Formatiert kopieren (für Word, E-Mail und Textfelder)"
            onClick={() => {
              const clean = stripCitations(text);
              void copyRichText(clean, renderMarkdown(clean)).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            <Copy size={14} aria-hidden /> {copied ? 'Kopiert' : 'Kopieren'}
          </button>
          {lastOfTurn && turn !== undefined && (
            <button type="button" className="quiet-btn" disabled={running} onClick={() => void app.regenerate(turn)}>
              <ArrowsClockwise size={14} aria-hidden /> Neu erzeugen
            </button>
          )}
          {speechMode && (
            <button type="button" className="quiet-btn" aria-pressed={speaking} onClick={() => (speaking ? stopSpeaking() : void speak(key, text, speechMode))}>
              {speaking ? <StopCircle size={14} aria-hidden /> : <SpeakerHigh size={14} aria-hidden />} {speaking ? 'Vorlesen stoppen' : 'Vorlesen'}
            </button>
          )}
          {knowledgeOk && (
            <button type="button" className="quiet-btn" onClick={() => app.openKnowledgeSaveForText(text)}>
              <BookmarkSimple size={14} aria-hidden /> Als Wissen speichern
            </button>
          )}
          <SaveMenu item={item} />
          <FeedbackButtons item={item} />
        </div>
      )}
    </div>
  );
}

function SourceIcon({ kind }: { kind: SourceRef['kind'] }) {
  const Icon = kind === 'file' ? FileText : kind === 'knowledge' ? Books : kind === 'web' ? Globe : Plug;
  return <Icon size={13} aria-hidden />;
}
