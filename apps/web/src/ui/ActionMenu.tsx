import { DotsThree } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useRef, useState } from 'react';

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

/** Kleines Aktionsmenü (⋯) mit Tastaturbedienung */
export function ActionMenu({ label, items }: { label: string; items: ActionEntry[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);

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
        <DotsThree size={16} weight="bold" />
      </button>
      {open && (
        <div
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
