import { DotsThree } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';

export interface ActionItem {
  label: string;
  onSelect(): void;
  danger?: boolean;
  /** eingerückt (z. B. Ordnerliste unter „Verschieben nach“) */
  indent?: boolean;
  disabled?: boolean;
  icon?: ReactNode;
}

export type ActionEntry = ActionItem | { heading: string };

const GAP = 4;
const EDGE = 8;

/** Lage am Knopf: darunter, wenn es passt, sonst darüber; bleibt immer im Fenster */
export function menuPosition(anchor: { left: number; right: number; top: number; bottom: number }, menu: { width: number; height: number }, win: { width: number; height: number }): { left: number; top: number; maxHeight: number } {
  const below = win.height - EDGE - anchor.bottom - GAP;
  const above = anchor.top - GAP - EDGE;
  const down = menu.height <= below || below >= above;
  const maxHeight = Math.max(0, down ? below : above);
  const height = Math.min(menu.height, maxHeight);
  // Linksbündig am Knopf; reicht der Platz nicht, rechtsbündig
  const left = anchor.left + menu.width <= win.width - EDGE ? anchor.left : anchor.right - menu.width;
  return { left: Math.max(EDGE, left), top: down ? anchor.bottom + GAP : anchor.top - GAP - height, maxHeight };
}

/** Kleines Aktionsmenü (⋯) mit Tastaturbedienung */
export function ActionMenu({ label, items }: { label: string; items: ActionEntry[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el || !root.current) return;
    const p = menuPosition(root.current.getBoundingClientRect(), { width: el.offsetWidth, height: el.scrollHeight }, { width: window.innerWidth, height: window.innerHeight });
    el.style.left = `${p.left}px`;
    el.style.top = `${p.top}px`;
    el.style.maxHeight = `${p.maxHeight}px`;
    // Rollt der Bereich mit dem Knopf, stünde das Menü daneben
    const close = (e: Event) => {
      if (e.type === 'resize' || (e.target as Node).contains(root.current)) setOpen(false);
    };
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    return () => {
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const onDoc = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    (root.current?.querySelector('[role="menuitem"]:not([disabled])') as HTMLElement | null)?.focus();
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open]);

  const move = (dir: 1 | -1) => {
    const all = [...(root.current?.querySelectorAll<HTMLElement>('[role="menuitem"]:not([disabled])') ?? [])];
    const i = all.indexOf(document.activeElement as HTMLElement);
    all[(i + dir + all.length) % all.length]?.focus();
  };

  return (
    <span className="action-menu" ref={root}>
      <button type="button" className="icon-btn" aria-label={label} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <DotsThree size={16} />
      </button>
      {open && (
        <div
          ref={list}
          className="action-list"
          role="menu"
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              move(1);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              move(-1);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              (root.current?.querySelector('button') as HTMLElement | null)?.focus();
            }
          }}
        >
          {items.map((it, i) =>
            'heading' in it ? (
              <p key={i} className="action-heading">
                {it.heading}
              </p>
            ) : (
              <button
                key={i}
                type="button"
                role="menuitem"
                disabled={it.disabled}
                className={`${it.danger ? 'is-danger' : ''}${it.indent ? ' is-indent' : ''}`}
                onClick={() => {
                  setOpen(false);
                  it.onSelect();
                }}
              >
                {it.icon}
                {it.label}
              </button>
            ),
          )}
        </div>
      )}
    </span>
  );
}
