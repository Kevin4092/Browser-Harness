import { parseCitations, type SourceRef } from '@bh/agent-core';

export const sourceKey = (s: SourceRef) => `${s.kind}:${s.ref.replace(/^\.\//, '')}`;

const shortLabel = (s: SourceRef) => (s.kind === 'file' ? (s.ref.split('/').pop() ?? s.ref) : s.label);

/** Quellen eines Zugs: aus den Werkzeugaufrufen und den Zitaten im Text, gemeinsam nummeriert (gleiche Quelle = gleiche Nummer) */
export function numberSources(fromTools: SourceRef[], text: string): SourceRef[] {
  const out = new Map<string, SourceRef>();
  for (const s of fromTools) if (!out.has(sourceKey(s))) out.set(sourceKey(s), { ...s, label: shortLabel(s) });
  for (const c of parseCitations(text)) if (!out.has(sourceKey(c.source))) out.set(sourceKey(c.source), { ...c.source, label: shortLabel(c.source) });
  return [...out.values()];
}
