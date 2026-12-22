import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { useMemo } from 'react';

/** Wie in der Web-App: keine Bedienelemente, nichts, was nachlädt oder die Seite umstellt */
const FORBID_TAGS = [
  ...['style', 'link', 'meta', 'base', 'iframe', 'object', 'embed', 'dialog', 'marquee', 'map', 'area'],
  ...['form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'label', 'fieldset'],
  ...['video', 'audio', 'source', 'track', 'picture'],
];
const FORBID_ATTR = ['style', 'class', 'id', 'popover', 'popovertarget', 'background', 'srcset'];

let hooked = false;
function ensureHook() {
  if (hooked) return;
  hooked = true;
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    // Erlaubt sind http(s) und //… (neuer Tab), mailto und interne #-Sprünge
    for (const name of ['href', 'xlink:href']) {
      const href = node.getAttribute(name)?.trim();
      if (href === undefined) continue;
      if (node.tagName === 'A' && /^(https?:|\/\/)/i.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      } else if (node.tagName !== 'A' || !/^(#|mailto:)/i.test(href)) node.removeAttribute(name);
    }
    if (node.tagName === 'IMG' && !/^(data:image\/|blob:)/i.test(node.getAttribute('src') ?? '')) node.removeAttribute('src');
  });
}

export function renderMarkdown(text: string): string {
  ensureHook();
  const html = marked.parse(text, { async: false, gfm: true, breaks: true }) as string;
  return DOMPurify.sanitize(html, { USE_PROFILES: { html: true, mathMl: true }, FORBID_TAGS, FORBID_ATTR, ALLOW_DATA_ATTR: false });
}

export function Markdown({ text }: { text: string }) {
  const html = useMemo(() => renderMarkdown(text), [text]);
  return <div className="md" dangerouslySetInnerHTML={{ __html: html }} />;
}
