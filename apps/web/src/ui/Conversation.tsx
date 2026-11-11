import { ArrowBendDownRight, ArrowCounterClockwise, BookmarkSimple, Copy, GitBranch, Lightning, X } from '@phosphor-icons/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { app } from '../state/app';
import { buildConversation, type ConvItem } from '../state/conversation';
import { useApp } from './hooks';
import { Markdown } from './Markdown';
import { ToolGroup } from './ToolRows';

export function Conversation() {
  const session = useApp((s) => s.session);
  const live = useApp((s) => s.live);
  const notices = useApp((s) => s.notices);
  const knowledgeOk = useApp((s) => s.knowledge.status === 'ready');
  const items = useMemo(() => buildConversation(session, live, notices), [session, live, notices]);
  const scroller = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  /** Nur Scrollen durch den Nutzer entscheidet, ob wir unten „kleben“ (nicht Layoutänderungen) */
  const userInput = useRef(0);

  useEffect(() => {
    const el = scroller.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items]);

  useEffect(() => {
    stick.current = true;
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
        stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
      }}
    >
      <div className="conversation-inner" role="log" aria-live="polite" aria-relevant="additions">
        {items.map((it) => (
          <Item key={it.key} item={it} knowledgeOk={knowledgeOk} running={live.running} />
        ))}
        {live.running && !live.streamText && !live.streamReasoning && <Working />}
      </div>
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
      return <UserMessage text={item.text} images={item.images} turn={item.turn} running={running} steered={item.steered} />;
    case 'assistant':
      return <AssistantMessage text={item.text} reasoning={item.reasoning} streaming={item.streaming} knowledgeOk={knowledgeOk} />;
    case 'tools':
      return <ToolGroup entries={item.entries} />;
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
            <Lightning size={14} weight="bold" aria-hidden /> {item.notice.text}
          </p>
        );
      return (
        <div className={`notice is-${item.notice.tone}`} role={item.notice.tone === 'error' ? 'alert' : undefined}>
          {item.notice.markdown ? <Markdown text={item.notice.text} /> : <p>{item.notice.text}</p>}
          <button type="button" className="icon-btn" aria-label="Hinweis schließen" onClick={() => app.dismissNotice(item.notice.id)}>
            <X size={14} weight="bold" />
          </button>
        </div>
      );
  }
}

function UserMessage({ text, images, turn, running, steered }: { text: string; images: string[]; turn?: number; running: boolean; steered?: boolean }) {
  return (
    <div className={`msg-user${steered ? ' is-steered' : ''}`}>
      {steered && (
        <span className="steer-label">
          <ArrowBendDownRight size={13} weight="bold" aria-hidden /> eingesteuert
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
      </div>
      {turn !== undefined && (
        <div className="msg-actions">
          <button type="button" className="quiet-btn" disabled={running} onClick={() => app.openDialog({ type: 'rewind', turn, text })}>
            <ArrowCounterClockwise size={14} weight="bold" aria-hidden /> Hierhin zurück
          </button>
          <button type="button" className="quiet-btn" disabled={running} onClick={() => void app.fork(turn, text)}>
            <GitBranch size={14} weight="bold" aria-hidden /> Ab hier abzweigen
          </button>
        </div>
      )}
    </div>
  );
}

function AssistantMessage({ text, reasoning, streaming, knowledgeOk }: { text: string; reasoning?: string; streaming?: boolean; knowledgeOk: boolean }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className={`msg-assistant${streaming ? ' is-streaming' : ''}`}>
      {reasoning && (
        <details className="reasoning" open={streaming && !text ? true : undefined}>
          <summary>Denkprozess</summary>
          <p>{reasoning}</p>
        </details>
      )}
      {text && <Markdown text={text} />}
      {!streaming && text && (
        <div className="msg-actions">
          <button
            type="button"
            className="quiet-btn"
            onClick={() => {
              void navigator.clipboard?.writeText(text).then(() => {
                setCopied(true);
                setTimeout(() => setCopied(false), 1500);
              });
            }}
          >
            <Copy size={14} weight="bold" aria-hidden /> {copied ? 'Kopiert' : 'Kopieren'}
          </button>
          {knowledgeOk && (
            <button type="button" className="quiet-btn" onClick={() => app.openKnowledgeSaveForText(text)}>
              <BookmarkSimple size={14} weight="bold" aria-hidden /> Als Wissen speichern
            </button>
          )}
        </div>
      )}
    </div>
  );
}
