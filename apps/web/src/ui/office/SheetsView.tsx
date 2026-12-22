import { type KeyboardEvent, memo, type PointerEvent, useCallback, useMemo, useRef, useState } from 'react';
import type { CellView, OfficeView, SheetView, ViewStyle } from '@bh/agent-core';
import { useNewestMark } from './marks';
import type { OnSelect } from './OfficePreview';

type Xlsx = Extract<OfficeView, { type: 'xlsx' }>;
interface Selection {
  r1: number;
  c1: number;
  r2: number;
  c2: number;
}

export function colName(c: number): string {
  let s = '';
  for (let n = c + 1; n > 0; n = Math.floor((n - 1) / 26)) s = String.fromCharCode(65 + ((n - 1) % 26)) + s;
  return s;
}
const refOf = (r: number, c: number) => `${colName(c)}${r}`;
const box = (s: Selection) => ({ top: Math.min(s.r1, s.r2), bottom: Math.max(s.r1, s.r2), left: Math.min(s.c1, s.c2), right: Math.max(s.c1, s.c2) });
export function selectionLabel(s: Selection): string {
  const b = box(s);
  const a = refOf(b.top, b.left);
  const z = refOf(b.bottom, b.right);
  return a === z ? a : `${a}:${z}`;
}

export function SheetsView({ view, onSelect }: { view: Xlsx; onSelect: OnSelect }) {
  const [name, setName] = useState(view.sheets[view.active]?.name ?? '');
  const [sel, setSel] = useState<Selection | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const drag = useRef(false);
  const sheet = view.sheets.find((s) => s.name === name) ?? view.sheets[0];

  const marks = useMemo(() => view.sheets.flatMap((s) => s.rows.flatMap((r) => r.cells.flatMap((c, i) => (c?.changed ? [`${s.name}!${refOf(r.n, i)}|${c.text}|${c.formula ?? ''}`] : [])))), [view]);
  useNewestMark(marks, (key) => {
    const at = key.indexOf('|');
    const bang = key.lastIndexOf('!', at);
    setName(key.slice(0, bang));
    requestAnimationFrame(() => root.current?.querySelector(`[data-ref="${key.slice(bang + 1, at)}"]`)?.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'smooth' }));
  });

  const report = useCallback((s: Selection | null, sheetName: string) => onSelect(s ? `Blatt ${sheetName}, ${selectionLabel(s)}` : null), [onSelect]);
  if (!sheet) return <p className="quiet">Die Datei enthält keine sichtbaren Tabellenblätter.</p>;

  const cellAt = (e: PointerEvent): { r: number; c: number } | null => {
    const td = (document.elementFromPoint(e.clientX, e.clientY) as HTMLElement | null)?.closest<HTMLElement>('td[data-r]');
    return td ? { r: Number(td.dataset.r), c: Number(td.dataset.c) } : null;
  };
  const down = (e: PointerEvent) => {
    const at = e.button === 0 ? cellAt(e) : null;
    if (!at) return;
    drag.current = true;
    setSel(e.shiftKey && sel ? { ...sel, r2: at.r, c2: at.c } : { r1: at.r, c1: at.c, r2: at.r, c2: at.c });
  };
  const move = (e: PointerEvent) => {
    const at = drag.current ? cellAt(e) : null;
    if (at && sel && (at.r !== sel.r2 || at.c !== sel.c2)) setSel({ ...sel, r2: at.r, c2: at.c });
  };
  const up = () => {
    if (drag.current) report(sel, sheet.name);
    drag.current = false;
  };
  const key = (e: KeyboardEvent) => {
    const step = ({ ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] } as Record<string, [number, number]>)[e.key];
    if (e.key === 'Escape') {
      setSel(null);
      report(null, sheet.name);
    }
    if (!step) return;
    e.preventDefault();
    const from = sel ?? { r1: 1, c1: 0, r2: 1, c2: -step[1] };
    const r2 = Math.min(Math.max(from.r2 + step[0], 1), sheet.rows.at(-1)?.n ?? 1);
    const c2 = Math.min(Math.max(from.c2 + step[1], 0), sheet.widths.length - 1);
    const next = e.shiftKey && sel ? { ...sel, r2, c2 } : { r1: r2, c1: c2, r2, c2 };
    setSel(next);
    report(next, sheet.name);
    root.current?.querySelector(`[data-ref="${refOf(r2, c2)}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  };

  const current = sel && sheet.rows.find((r) => r.n === sel.r1)?.cells[sel.c1];
  const shownRows = sheet.rows.at(-1)?.n ?? 0;
  const stale = sheet.rows.some((r) => r.cells.some((c) => c?.stale));
  return (
    <div className="live-sheet">
      <p className="live-formula">
        <span className="live-formula-ref">{sel ? selectionLabel(sel) : ''}</span>
        <span className="live-formula-text">{current ? (current.formula ?? current.text) : ''}</span>
      </p>
      <div className="live-grid" ref={root} tabIndex={0} role="group" aria-label={`Tabellenblatt ${sheet.name}. Mit den Pfeiltasten eine Zelle wählen.`} onPointerDown={down} onPointerMove={move} onPointerUp={up} onKeyDown={key}>
        <Grid sheet={sheet} styles={view.styles} sel={sel} />
      </div>
      <div className="live-tabs">
        {view.sheets.map((s) => (
          <button
            key={s.name}
            type="button"
            aria-pressed={s.name === sheet.name}
            className={`live-tab${s.name === sheet.name ? ' is-active' : ''}`}
            onClick={() => {
              setName(s.name);
              setSel(null);
              onSelect(null);
            }}
          >
            {s.name}
            {s.changed > 0 && <span className="live-tab-count" title={`${s.changed} geänderte Zellen`}>{s.changed}</span>}
          </button>
        ))}
      </div>
      {(sheet.totalRows > shownRows || sheet.totalCols > sheet.widths.length) && (
        <p className="quiet small">
          Zu sehen sind {shownRows} von {sheet.totalRows} Zeilen{sheet.totalCols > sheet.widths.length ? ` und ${sheet.widths.length} von ${sheet.totalCols} Spalten` : ''}.
        </p>
      )}
      {stale && <p className="quiet small">Kursive Werte mit gepunkteter Linie rechnet erst Excel beim Öffnen neu.</p>}
    </div>
  );
}

function Grid({ sheet, styles, sel }: { sheet: SheetView; styles: ViewStyle[]; sel: Selection | null }) {
  // Verbundene Zellen: Anfangszelle bekommt die Spanne, die übrigen fallen weg
  const { span, covered } = useMemo(() => {
    const spans = new Map<string, { rows: number; cols: number }>();
    const hidden = new Set<string>();
    const visible = new Set(sheet.rows.map((r) => r.n));
    for (const m of sheet.merges) {
      let rows = 0;
      for (let r = m.row; r < m.row + m.rows; r++) {
        if (visible.has(r)) rows++;
        for (let c = m.col; c < m.col + m.cols; c++) if (r !== m.row || c !== m.col) hidden.add(refOf(r, c));
      }
      spans.set(refOf(m.row, m.col), { rows, cols: m.cols });
    }
    return { span: spans, covered: hidden };
  }, [sheet]);
  const b = sel && box(sel);
  return (
    <table style={{ width: 44 + sheet.widths.reduce((a, w) => a + w, 0) }}>
      <colgroup>
        <col style={{ width: 44 }} />
        {sheet.widths.map((w, i) => (
          <col key={i} style={w ? { width: w } : { visibility: 'collapse', width: 0 }} />
        ))}
      </colgroup>
      <thead>
        <tr>
          <th />
          {sheet.widths.map((_, c) => (
            <th key={c} className={b && c >= b.left && c <= b.right ? 'is-selected' : undefined}>
              {colName(c)}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((r) => {
          const inside = b && r.n >= b.top && r.n <= b.bottom;
          return <Row key={r.n} n={r.n} height={r.height} cells={r.cells} styles={styles} span={span} covered={covered} from={inside ? b.left : -1} to={inside ? b.right : -1} />;
        })}
      </tbody>
    </table>
  );
}

const Row = memo(function Row({ n, height, cells, styles, span, covered, from, to }: { n: number; height?: number; cells: (CellView | null)[]; styles: ViewStyle[]; span: Map<string, { rows: number; cols: number }>; covered: Set<string>; from: number; to: number }) {
  return (
    <tr style={height ? { height } : undefined}>
      <th className={from >= 0 ? 'is-selected' : undefined}>{n}</th>
      {cells.map((cell, c) => {
        const ref = refOf(n, c);
        if (covered.has(ref)) return null;
        const s = span.get(ref);
        const style = cell?.style === undefined ? undefined : styles[cell.style];
        // Langer Text läuft wie in Excel über leere Nachbarzellen
        const spills = !!cell?.text && !cell.numeric && !s && !style?.whiteSpace && !cells[c + 1]?.text;
        const cls = [cell?.numeric && 'is-number', spills && 'is-spilling', cell?.stale && 'is-stale', cell?.changed && 'is-changed', c >= from && c <= to && 'is-selected'].filter(Boolean).join(' ');
        return (
          <td key={c} data-ref={ref} data-r={n} data-c={c} className={cls || undefined} style={style} rowSpan={s?.rows} colSpan={s?.cols} title={cell?.formula}>
            {cell?.text}
          </td>
        );
      })}
    </tr>
  );
});
