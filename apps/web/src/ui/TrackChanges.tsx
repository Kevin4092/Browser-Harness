import { useMemo, useState } from 'react';
import { computeDiff, summarizeDiff } from '../state/diff';

/** Änderungen im Stil „Änderungen nachverfolgen“: eingefügt grün unterstrichen, gelöscht rot durchgestrichen. */
export function TrackChanges({ before, after, maxHeight }: { before: string; after: string; maxHeight?: number }) {
  const diff = useMemo(() => computeDiff(before, after), [before, after]);
  const [open, setOpen] = useState<Record<number, boolean>>({});
  if (!before && after) {
    return (
      <div className="tc" style={maxHeight ? { maxHeight } : undefined}>
        <p className="tc-note">Neue Datei</p>
        <div className="tc-body">{after}</div>
      </div>
    );
  }
  return (
    <div className="tc" style={maxHeight ? { maxHeight } : undefined}>
      <p className="tc-note">{summarizeDiff(diff)}</p>
      <div className="tc-body">
        {diff.blocks.map((b, i) => {
          if (b.kind === 'same') return <span key={i}>{b.text}</span>;
          if (b.kind === 'collapsed') {
            if (open[i]) return <span key={i}>{b.text}</span>;
            return (
              <button key={i} type="button" className="tc-fold" onClick={() => setOpen((o) => ({ ...o, [i]: true }))}>
                … {b.count} unveränderte {b.count === 1 ? 'Zeile' : 'Zeilen'}
              </button>
            );
          }
          return (
            <span key={i}>
              {b.segments.map((s, k) =>
                s.type === 'ins' ? (
                  <ins key={k} className="tc-ins">
                    {s.text}
                  </ins>
                ) : s.type === 'del' ? (
                  <del key={k} className="tc-del">
                    {s.text}
                  </del>
                ) : (
                  <span key={k}>{s.text}</span>
                ),
              )}
            </span>
          );
        })}
      </div>
    </div>
  );
}
