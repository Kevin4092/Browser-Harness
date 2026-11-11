import { CaretRight, CircleNotch } from '@phosphor-icons/react';
import { useEffect, useRef, useState } from 'react';
import { DiffView } from './Preview.js';
import { Markdown } from './Markdown.js';
import type { ChatItem } from './store.js';
import { formatDuration, splitTitle, toolIcon } from './toolText.js';

type ToolItem = Extract<ChatItem, { type: 'tool' }>;
type Row = { kind: 'item'; item: ChatItem } | { kind: 'reads'; items: ToolItem[] };

/** Mehrere Lesezugriffe hintereinander werden zu einer Zeile gebündelt */
export function groupRows(items: ChatItem[]): Row[] {
  const rows: Row[] = [];
  for (const item of items) {
    if (item.type === 'tool' && item.kind === 'read' && item.status === 'ok') {
      const last = rows[rows.length - 1];
      if (last?.kind === 'reads') {
        last.items.push(item);
        continue;
      }
      rows.push({ kind: 'reads', items: [item] });
    } else rows.push({ kind: 'item', item });
  }
  return rows.map((r) => (r.kind === 'reads' && r.items.length === 1 ? { kind: 'item', item: r.items[0]! } : r));
}

function ToolDetails({ item }: { item: ToolItem }) {
  const d = item.display as { type?: string; before?: string; after?: string } | undefined;
  if (d?.type === 'diff' && d.before !== undefined && d.after !== undefined) return <DiffView before={d.before} after={d.after} />;
  const text = item.content ?? '';
  return <div className="tool-result">{text.length > 1500 ? `${text.slice(0, 1500)} …` : text}</div>;
}

export function ToolLine({ item }: { item: ToolItem }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(item.name);
  const { verb, object } = splitTitle(item.title);
  const failed = item.status === 'error';
  const denied = item.status === 'denied';
  return (
    <div className={`tool ${item.status}`}>
      <button className="tool-line" aria-expanded={open} onClick={() => setOpen(!open)} disabled={item.status === 'running'}>
        <span className="tool-icon">{item.status === 'running' ? <Icon size={18} weight="bold" className="pulse" /> : <Icon size={18} weight="bold" />}</span>
        <span className="tool-text">
          {verb}
          {object && (
            <>
              {' '}
              <strong>{object}</strong>
            </>
          )}
          {denied && <span className="tool-flag"> · abgelehnt</span>}
          {failed && <span className="tool-flag err"> · fehlgeschlagen</span>}
        </span>
        <span className="tool-time">{formatDuration(item.durationMs)}</span>
        {item.status !== 'running' && <CaretRight size={12} weight="bold" className={`tool-caret ${open ? 'open' : ''}`} />}
      </button>
      {open && <ToolDetails item={item} />}
    </div>
  );
}

function ReadGroup({ items }: { items: ToolItem[] }) {
  const [open, setOpen] = useState(false);
  const Icon = toolIcon(items[0]!.name);
  const total = items.reduce((s, i) => s + (i.durationMs ?? 0), 0);
  return (
    <div className="tool ok">
      <button className="tool-line" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="tool-icon">
          <Icon size={18} weight="bold" />
        </span>
        <span className="tool-text">
          Hat <strong>{items.length} Stellen</strong> gelesen
        </span>
        <span className="tool-time">{formatDuration(total)}</span>
        <CaretRight size={12} weight="bold" className={`tool-caret ${open ? 'open' : ''}`} />
      </button>
      {open && items.map((i) => <ToolLine key={i.id} item={i} />)}
    </div>
  );
}

export function Chat({ items, running, status, empty, onLogin }: { items: ChatItem[]; running: boolean; status: string; empty: React.ReactNode; onLogin: () => void }) {
  const end = useRef<HTMLDivElement>(null);
  useEffect(() => {
    end.current?.scrollIntoView({ block: 'end' });
  }, [items, running]);
  if (!items.length) return <div className="chat chat-empty">{empty}</div>;
  const rows = groupRows(items);
  const last = items[items.length - 1];
  return (
    <div className="chat" role="log" aria-live="polite">
      {rows.map((r, i) => {
        if (r.kind === 'reads') return <ReadGroup key={`g${r.items[0]!.id}`} items={r.items} />;
        const it = r.item;
        switch (it.type) {
          case 'user':
            return (
              <div key={it.id} className="msg-user">
                <div>{it.text}</div>
              </div>
            );
          case 'assistant':
            return (
              <div key={it.id} className="msg-assistant">
                <Markdown text={it.text} />
              </div>
            );
          case 'tool':
            return <ToolLine key={it.id} item={it} />;
          case 'notice':
            return (
              <div key={it.id} className={`notice ${it.tone}`}>
                <span>{it.text}</span>
                {it.login && (
                  <button className="btn btn-quiet" onClick={onLogin}>
                    Anmelden
                  </button>
                )}
              </div>
            );
        }
      })}
      {running && (!last || last.type === 'user' || (last.type === 'tool' && last.status !== 'running')) && (
        <div className="thinking">
          <CircleNotch size={16} weight="bold" className="spin" />
          <span>{status || 'Denkt nach …'}</span>
        </div>
      )}
      <div ref={end} />
    </div>
  );
}
