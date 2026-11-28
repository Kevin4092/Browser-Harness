import { CaretDown, Check } from '@phosphor-icons/react';
import { type ReactNode, useEffect, useId, useRef, useState } from 'react';

export interface MenuOption<T extends string> {
  value: T;
  label: string;
  description?: string;
}

/** Auswahlmenü (schwebend, mit Tastatur bedienbar) */
export function MenuSelect<T extends string>({
  value,
  options,
  onChange,
  label,
  children,
  placement = 'up',
  disabled,
  tour,
}: {
  value: T;
  options: MenuOption<T>[];
  onChange(v: T): void;
  label: string;
  children?: ReactNode;
  placement?: 'up' | 'down';
  disabled?: boolean;
  /** Marke für den Rundgang (data-tour) */
  tour?: string;
}) {
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const root = useRef<HTMLDivElement>(null);
  const listId = useId();
  const current = options.find((o) => o.value === value);

  useEffect(() => {
    if (!open) return;
    setActive(Math.max(0, options.findIndex((o) => o.value === value)));
    const onDoc = (e: MouseEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('mousedown', onDoc);
    return () => document.removeEventListener('mousedown', onDoc);
  }, [open, options, value]);

  useEffect(() => {
    if (open) (root.current?.querySelectorAll('[role="option"]')[active] as HTMLElement | undefined)?.focus();
  }, [open, active]);

  function choose(v: T) {
    onChange(v);
    setOpen(false);
    (root.current?.querySelector('.menu-trigger') as HTMLElement | null)?.focus();
  }

  return (
    <div className="menu" ref={root} data-tour={tour}>
      <button
        type="button"
        className="menu-trigger"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={listId}
        aria-label={`${label}: ${current?.label ?? value}`}
        disabled={disabled}
        onClick={() => setOpen(!open)}
      >
        {children ?? current?.label ?? value}
        <CaretDown size={12} aria-hidden />
      </button>
      {open && (
        <ul
          className={`menu-list is-${placement}`}
          role="listbox"
          id={listId}
          aria-label={label}
          onKeyDown={(e) => {
            if (e.key === 'ArrowDown') {
              e.preventDefault();
              setActive((a) => (a + 1) % options.length);
            } else if (e.key === 'ArrowUp') {
              e.preventDefault();
              setActive((a) => (a - 1 + options.length) % options.length);
            } else if (e.key === 'Escape') {
              e.preventDefault();
              e.stopPropagation();
              setOpen(false);
              (root.current?.querySelector('.menu-trigger') as HTMLElement | null)?.focus();
            } else if (e.key === 'Tab') setOpen(false);
          }}
        >
          {options.map((o, i) => (
            <li
              key={o.value}
              role="option"
              aria-selected={o.value === value}
              tabIndex={i === active ? 0 : -1}
              className={i === active ? 'is-active' : ''}
              onMouseEnter={() => setActive(i)}
              onClick={() => choose(o.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  choose(o.value);
                }
              }}
            >
              <span className="menu-check" aria-hidden>
                {o.value === value ? <Check size={14} /> : null}
              </span>
              <span>
                <span className="menu-label">{o.label}</span>
                {o.description && <span className="menu-desc">{o.description}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
