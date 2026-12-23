/**
 * HTML → lesbarer Text (Readability) → Markdown.
 *
 * Bewusst reines JavaScript: Die Umwandlung läuft in einem worker_thread (html-worker.mjs), und dort gibt es
 * weder unter tsx noch unter Vitest verlässlich einen TypeScript-Lader. Typen: html-markdown.d.mts.
 */
import { Readability } from '@mozilla/readability';
import { parseHTML } from 'linkedom';
import TurndownService from 'turndown';

/** Readability wächst mit der Schachtelungstiefe stärker als quadratisch; echte Seiten bleiben weit darunter */
const MAX_DEPTH = 200;

const turndown = new TurndownService({ headingStyle: 'atx', codeBlockStyle: 'fenced', bulletListMarker: '-', emDelimiter: '*' });
const DROP = new Set(['script', 'style', 'noscript', 'iframe', 'svg', 'form']);
turndown.remove((node) => DROP.has(node.nodeName.toLowerCase()));

function tooDeep(root) {
  const stack = [[root, 1]];
  while (stack.length) {
    const [el, depth] = stack.pop();
    if (depth > MAX_DEPTH) return true;
    for (let c = el.firstElementChild; c; c = c.nextElementSibling) stack.push([c, depth + 1]);
  }
  return false;
}

/** <local-time datetime="…" timezone="…">: Browser rechnen hier in die Ortszeit um; roh stünde Weltzeit da, oft mit dem falschen Tag */
function localTimes(doc) {
  for (const el of Array.from(doc.querySelectorAll('local-time[datetime]'))) {
    const raw = el.getAttribute('datetime').trim();
    const at = new Date(/(z|gmt|utc|[+-]\d\d:?\d\d)$/i.test(raw) ? raw : `${raw}${/^\d{4}-\d\d-\d\dT/.test(raw) ? 'Z' : ' UTC'}`);
    if (Number.isNaN(at.getTime())) continue;
    const zone = el.getAttribute('timezone') || el.getAttribute('time-zone');
    if (!zone) continue;
    const dateOnly = el.getAttribute('format') === 'date';
    try {
      el.textContent = new Intl.DateTimeFormat('sv-SE', { timeZone: zone, dateStyle: 'short', ...(dateOnly ? {} : { timeStyle: 'short' }) }).format(at) + (dateOnly ? '' : ` (${zone})`);
    } catch {
      /* unbekannte Zeitzone: unverändert lassen */
    }
  }
}

export function htmlToMarkdown(htmlIn, pageUrl) {
  const html = /<(html|body)[\s>]/i.test(htmlIn) ? htmlIn : `<html><body>${htmlIn}</body></html>`;
  const absolutize = (doc) => {
    for (const a of Array.from(doc.querySelectorAll('a[href]'))) {
      try {
        a.setAttribute('href', new URL(a.getAttribute('href'), pageUrl).toString());
      } catch {
        /* unverändert lassen */
      }
    }
  };
  const { document } = parseHTML(html);
  const title = (document.querySelector('title')?.textContent ?? '').trim();
  let content = '';
  let articleTitle = '';
  try {
    if (!tooDeep(document.documentElement)) {
      absolutize(document);
      localTimes(document);
      const article = new Readability(document, { charThreshold: 200 }).parse();
      if (article?.content && (article.textContent ?? '').trim().length > 200) {
        content = article.content;
        articleTitle = article.title ?? '';
      }
    }
  } catch {
    /* Fallback unten */
  }
  if (!content) {
    const { document: d2 } = parseHTML(html);
    for (const el of Array.from(d2.querySelectorAll('script,style,nav,footer,header,aside,noscript'))) el.remove();
    absolutize(d2);
    localTimes(d2);
    content = d2.body?.innerHTML ?? html;
  }
  const markdown = turndown.turndown(content).replace(/\n{3,}/g, '\n\n').trim();
  return { title: (articleTitle || title).trim(), markdown };
}
