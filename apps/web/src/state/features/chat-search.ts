/**
 * Suche innerhalb der sichtbaren Nachrichten im Gespräch.
 * Markiert Textknoten nach dem Rendern mit <mark class="chat-hit"> und räumt sie wieder sauber auf,
 * ohne renderMarkdown() oder die HTML-Bereinigung anzutasten.
 */
const HIT_CLASS = 'chat-hit';
const SKIP_TAGS = new Set(['SCRIPT', 'STYLE', 'BUTTON', 'INPUT', 'TEXTAREA', 'SELECT', 'MARK', 'SVG']);

/** Entfernt alle Suchmarkierungen und fügt geteilte Textknoten wieder zusammen */
export function clearHighlights(root: HTMLElement): void {
  const marks = root.querySelectorAll<HTMLElement>(`mark.${HIT_CLASS}`);
  for (const mark of marks) {
    const parent = mark.parentNode;
    if (!parent) continue;
    parent.replaceChild(document.createTextNode(mark.textContent ?? ''), mark);
    parent.normalize();
  }
}

/** Findet alle nicht überlappenden Fundstellen von needle in text (Groß-/Kleinschreibung egal) */
export function findMatchRanges(text: string, needle: string): [number, number][] {
  const q = needle.trim().toLowerCase();
  if (!q) return [];
  const lower = text.toLowerCase();
  const ranges: [number, number][] = [];
  let idx = lower.indexOf(q);
  while (idx >= 0) {
    ranges.push([idx, idx + q.length]);
    idx = lower.indexOf(q, idx + q.length);
  }
  return ranges;
}

/** Markiert alle Vorkommen von query (Groß-/Kleinschreibung egal) innerhalb der Chat-Nachrichten */
export function highlightMatches(root: HTMLElement, query: string): HTMLElement[] {
  clearHighlights(root);
  const needle = query.trim().toLowerCase();
  if (!needle) return [];

  const targets = root.querySelectorAll<HTMLElement>('.msg-user .bubble, .msg-assistant .md');
  const hits: HTMLElement[] = [];

  for (const container of targets) {
    const walker = document.createTreeWalker(container, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (!node.nodeValue || !node.nodeValue.trim()) return NodeFilter.FILTER_REJECT;
        let el = node.parentElement;
        while (el && el !== container) {
          if (SKIP_TAGS.has(el.tagName) || el.classList.contains('md-code-bar') || el.classList.contains('md-table-bar')) {
            return NodeFilter.FILTER_REJECT;
          }
          el = el.parentElement;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const textNodes: Text[] = [];
    let cur = walker.nextNode();
    while (cur) {
      textNodes.push(cur as Text);
      cur = walker.nextNode();
    }

    for (const node of textNodes) {
      const text = node.nodeValue ?? '';
      const ranges = findMatchRanges(text, needle);
      if (!ranges.length) continue;

      const frag = document.createDocumentFragment();
      let pos = 0;
      for (const [start, end] of ranges) {
        if (start > pos) frag.appendChild(document.createTextNode(text.slice(pos, start)));
        const mark = document.createElement('mark');
        mark.className = HIT_CLASS;
        mark.textContent = text.slice(start, end);
        frag.appendChild(mark);
        hits.push(mark);
        pos = end;
      }
      if (pos < text.length) frag.appendChild(document.createTextNode(text.slice(pos)));
      node.parentNode?.replaceChild(frag, node);
    }
  }

  return hits;
}
