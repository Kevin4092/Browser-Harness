/**
 * Markdown des Modells in HTML für das Einfügen in Webseiten. Rohes HTML wird als Text gezeigt, Verweise nur
 * mit unbedenklichen Adressen, Bilder als Verweis (ein eingebettetes Bild würde sofort etwas abrufen).
 */
import { Marked } from 'marked';

const escape = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function safeHref(href: string): string | null {
  const h = href.trim();
  // Steuer- und Leerzeichen entfernt der Browser vor dem Lesen des Schemas
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(h.replace(/[\u0000-\u0020]/g, ''))?.[1]?.toLowerCase();
  return !scheme || ['http', 'https', 'mailto', 'tel'].includes(scheme) ? h : null;
}

const marked = new Marked({
  gfm: true,
  renderer: {
    html({ text }) {
      return escape(text);
    },
    link({ href, tokens }) {
      const text = this.parser.parseInline(tokens);
      const safe = safeHref(href);
      return safe ? `<a href="${escape(safe)}">${text}</a>` : text;
    },
    image({ href, text }) {
      const safe = safeHref(href);
      return safe ? `<a href="${escape(safe)}">${escape(text || safe)}</a>` : escape(text);
    },
    checkbox({ checked }) {
      return checked ? '[x] ' : '[ ] ';
    },
  },
});

const BLOCK = '</?(?:ul|ol|li|p|h[1-6]|table|thead|tbody|tr|th|td|blockquote|pre|hr)(?:\\s[^>]*)?>';
const AFTER_BLOCK = new RegExp(`(${BLOCK})\\n+`, 'g');
const BEFORE_BLOCK = new RegExp(`\\n+(?=${BLOCK})`, 'g');

export function markdownToHtml(markdown: string): string {
  // Umbrüche zwischen Blöcken machen manche Editoren zu leeren Absätzen
  return (marked.parse(markdown, { async: false }) as string).trim().replace(AFTER_BLOCK, '$1').replace(BEFORE_BLOCK, '');
}

/** Reiner Text zum eigenen HTML von oben: für normale Eingabefelder und als text/plain beim Einfügen */
export function htmlToText(html: string): string {
  return html
    .replace(/<pre><code[^>]*>([\s\S]*?)<\/code><\/pre>/g, '$1')
    .replace(/<li>\s*/g, '- ')
    .replace(/<\/(td|th)>\s*<(td|th)[^>]*>/g, '\t')
    .replace(/<br\s*\/?>/g, '\n')
    .replace(/<\/(p|h[1-6]|li|tr|blockquote|ul|ol|table)>/g, '\n')
    .replace(/<[^>]+>/g, '')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{2,}/g, '\n')
    .trim();
}
