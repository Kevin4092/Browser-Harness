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

/** Rechter und linker Rand des sichtbaren Bereichs: Fenster, enger durch Vorfahren, die seitlich abschneiden */
function visibleBounds(el: HTMLElement): { left: number; right: number } {
  let left = 0;
  let right = window.innerWidth;
  for (let p = el.parentElement; p && p !== document.body; p = p.parentElement) {
    const o = getComputedStyle(p).overflowX;
    if (o === 'visible') continue;
    const r = p.getBoundingClientRect();
    left = Math.max(left, r.left);
    right = Math.min(right, r.right);
  }
  return { left, right };
}

/** Kleines Aktionsmenü (⋯) mit Tastaturbedienung */
export function ActionMenu({ label, items }: { label: string; items: ActionEntry[] }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  const list = useRef<HTMLDivElement>(null);

  // Liste zur anderen Seite aufklappen, wenn sie sonst abgeschnitten würde (z. B. von der Seitenleiste)
  useLayoutEffect(() => {
    const el = list.current;
    if (!open || !el) return;
    el.style.left = '';
    el.style.right = '';
    const b = visibleBounds(el);
    const r = el.getBoundingClientRect();
    if (r.right > b.right) {
      el.style.left = 'auto';
      el.style.right = '0';
    } else if (r.left < b.left) {
      el.style.left = '0';
      el.style.right = 'auto';
    }
    const after = el.getBoundingClientRect();
    // Auch umgeklappt zu breit: an den sichtbaren Rand schieben
    if (after.left < b.left || after.right > b.right) {
      const anchor = root.current!.getBoundingClientRect();
      el.style.right = 'auto';
      el.style.left = `${Math.round(b.left - anchor.left + Math.max(0, (b.right - b.left - after.width) / 2))}px`;
    }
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
