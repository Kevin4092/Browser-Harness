import type { ChangePreview } from '@bh/agent-core';
import { useMemo } from 'react';
import { collapseSame, diffWords } from './diff.js';

/** Änderungen im Stil von „Änderungen nachverfolgen“: Einfügungen unterstrichen grün, Löschungen durchgestrichen rot */
export function DiffView({ before, after }: { before: string; after: string }) {
  const parts = useMemo(() => {
    const d = diffWords(before, after);
    return d ? collapseSame(d) : null;
  }, [before, after]);
  if (!parts) {
    return (
      <div className="diff">
        <del>{before}</del>
        <ins>{after}</ins>
      </div>
    );
  }
  return (
    <div className="diff">
      {parts.map((p, i) => (p.type === 'ins' ? <ins key={i}>{p.text}</ins> : p.type === 'del' ? <del key={i}>{p.text}</del> : <span key={i}>{p.text}</span>))}
    </div>
  );
}

export function PreviewView({ preview }: { preview: ChangePreview | null }) {
  if (!preview) return null;
  switch (preview.type) {
    case 'diff':
      return (
        <div className="preview">
          <div className="preview-title">{preview.path}</div>
          <DiffView before={preview.before} after={preview.after} />
        </div>
      );
    case 'create':
      return (
        <div className="preview">
          <div className="preview-title">{preview.path}</div>
          <div className="diff">
            <ins>{preview.content}</ins>
          </div>
        </div>
      );
    case 'text':
      return (
        <div className="preview">
          <div className="diff">{preview.text}</div>
        </div>
      );
    case 'binary':
      return (
        <div className="preview">
          <div className="preview-title">{preview.path}</div>
          <div className="diff">{preview.summary}</div>
        </div>
      );
    case 'code':
      return (
        <div className="preview">
          <pre className="code">{preview.code}</pre>
        </div>
      );
    case 'delete':
      return (
        <div className="preview">
          <div className="diff">
            <del>{preview.paths.join('\n')}</del>
          </div>
        </div>
      );
    case 'move':
      return (
        <div className="preview">
          <div className="diff">
            <del>{preview.from}</del> → <ins>{preview.to}</ins>
          </div>
        </div>
      );
  }
}
