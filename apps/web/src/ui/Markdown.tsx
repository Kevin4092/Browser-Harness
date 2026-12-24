import DOMPurify from 'dompurify';
import 'katex/dist/katex.min.css';
import { Marked, Renderer, type TokenizerAndRendererExtension, type Tokens } from 'marked';
import markedKatex from 'marked-katex-extension';
import { memo, type MouseEvent, useEffect, useId, useMemo, useRef, useState } from 'react';
import { rowsToCsv, rowsToTsv, tableRows, triggerTextDownload } from '../state/features/markdown-copy';

/** Zitat im Text ([[pfad]], [[wissen:…]], [[https://…]]) → Nummer und ob anklickbar */
export type CiteResolver = (raw: string) => { n: number; clickable: boolean; title: string } | null;

let currentCite: CiteResolver | null = null;

const escapeAttr = (s: string) => s.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;').replace(/>/g, '&gt;');

const citeExtension: TokenizerAndRendererExtension = {
  name: 'cite',
  level: 'inline',
  start: (src: string) => src.indexOf('[['),
  tokenizer(src: string) {
    const m = /^\[\[([^\]\n]{1,300})\]\]/.exec(src);
    if (m) return { type: 'cite', raw: m[0], text: m[1]! };
    return undefined;
  },
  renderer(token) {
    const raw = token.raw as string;
    const r = currentCite?.(raw);
    if (!r) return `<span class="cite-plain">${escapeAttr(String(token.text))}</span>`;
    if (!r.clickable) return `<span class="cite is-static" title="${escapeAttr(r.title)}">${r.n}</span>`;
    return `<a class="cite" href="#" data-cite="${escapeAttr(raw)}" title="${escapeAttr(r.title)}" aria-label="Quelle ${r.n}: ${escapeAttr(r.title)}">${r.n}</a>`;
  },
};

/**
 * Selbst erzeugtes HTML (Formeln, Zitate, Code) geht nicht durch den strengen Filter für Modelltext:
 * An seiner Stelle steht ein Platzhalter mit zufälligem, je Aufruf neuem Kennzeichen, den rohes HTML
 * aus der Antwort nicht erraten kann. So braucht Modell-HTML nie class, style, id oder data-*.
 */
let held: { token: string; parts: string[] } = { token: '', parts: [] };
const hold = (html: string) => `\uE000${held.token}:${held.parts.push(html) - 1}\uE001`;

function holdOutput(ext: TokenizerAndRendererExtension): TokenizerAndRendererExtension {
  if (!('renderer' in ext) || !ext.renderer) return ext;
  const render = ext.renderer;
  return {
    ...ext,
    renderer(token) {
      const out = render.call(this, token);
      return typeof out === 'string' ? hold(out) : out;
    },
  };
}

const md = new Marked({ gfm: true, breaks: false });
// trust: false sperrt \href, \includegraphics und \htmlStyle; maxSize deckelt \rule und Abstände (em)
const katex = markedKatex({ throwOnError: false, nonStandard: true, output: 'htmlAndMathml', trust: false, maxSize: 40 });
md.use({ extensions: [...(katex.extensions as TokenizerAndRendererExtension[]), citeExtension].map(holdOutput) });
md.use({
  renderer: {
    code(token: Tokens.Code) {
      return hold(Renderer.prototype.code.call(this, token));
    },
  },
});

/** Für Modell-HTML verboten: alles, was bedienbar ist, nachlädt, überdeckt oder die Seite umstellt */
const FORBID_TAGS = [
  ...['style', 'link', 'meta', 'base', 'iframe', 'object', 'embed', 'dialog', 'marquee', 'map', 'area'],
  ...['form', 'input', 'button', 'textarea', 'select', 'option', 'optgroup', 'datalist', 'label', 'fieldset'],
  ...['video', 'audio', 'source', 'track', 'picture'],
];
const PROFILE = { USE_PROFILES: { html: true, mathMl: true }, FORBID_TAGS };
const FORBID_ATTR = ['style', 'class', 'id', 'popover', 'popovertarget', 'background', 'srcset'];

/** Erlaubt sind http(s) und //… (extern), mailto und interne #-Sprünge; alles andere ist kein Link. */
function linkKind(href: string): 'extern' | 'lokal' | null {
  const u = href.trim();
  if (/^(https?:|\/\/)/i.test(u)) return 'extern';
  return /^(#|mailto:)/i.test(u) ? 'lokal' : null;
}

// Eigene Instanz: Mermaid nutzt das Standard-DOMPurify und soll von diesen Regeln nichts merken
let purifier: typeof DOMPurify | null = null;
function purify(): typeof DOMPurify {
  if (purifier) return purifier;
  purifier = DOMPurify(window);
  purifier.addHook('afterSanitizeAttributes', (node) => {
    for (const name of ['href', 'xlink:href']) {
      const href = node.getAttribute(name);
      if (href === null) continue;
      const kind = node.tagName === 'A' ? linkKind(href) : null;
      if (!kind) node.removeAttribute(name);
      else if (kind === 'extern') {
        // Links nach außen immer in neuem Tab, ohne Zugriff auf diese Seite
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
    // Bilder nur aus dem Text selbst: sonst ruft schon das Anzeigen Adressen auf (z. B. /auth/logout)
    if (node.tagName === 'IMG' && !/^(data:image\/|blob:)/i.test(node.getAttribute('src') ?? '')) node.removeAttribute('src');
  });
  return purifier;
}

/** Modell-HTML streng säubern, dann die Platzhalter durch das eigene HTML ersetzen */
function sanitizeAnswer(html: string): string {
  const { token, parts } = held;
  const box = purify().sanitize(html, { ...PROFILE, FORBID_ATTR, ALLOW_DATA_ATTR: false, RETURN_DOM_FRAGMENT: true })!;
  const doc = box.ownerDocument!;
  const slot = new RegExp(`\uE000${token}:(\\d+)\uE001`, 'g');
  const walker = doc.createTreeWalker(box, 1 | 4 /* Elemente und Text */);
  const texts: Text[] = [];
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n.nodeType === 3) texts.push(n as Text);
    // Platzhalter in Attributen (z. B. Formel im Bildtext) ersatzlos streichen
    else for (const a of [...(n as Element).attributes]) if (a.value.includes(token)) a.value = a.value.replace(slot, '');
  }
  for (const t of texts) {
    const pieces = t.data.split(slot);
    if (pieces.length > 1) t.replaceWith(...pieces.map((p, i) => (i % 2 ? purify().sanitize(parts[Number(p)]!, { ...PROFILE, RETURN_DOM_FRAGMENT: true })! : p)));
  }
  const out = doc.createElement('div');
  out.append(box);
  return out.innerHTML;
}

/**
 * \[ … \] ist in Markdown auch eine maskierte eckige Klammer, z. B. eine Quellennummer [\[1\]](…) oder ein Titel.
 * Formel nur, wenn sie eine eigene Zeile hat oder Formelzeichen enthält.
 */
const isFormula = (f: string, before: string, after: string) => !/^\s*\d+\s*$/.test(f) && (/[\\^_={}]/.test(f) || (/(^|\n)[ \t]*$/.test(before) && /^[ \t.,;]*(\n|$)/.test(after)));

/** \( … \) und \[ … \] in $-Schreibweise umwandeln – außerhalb von Code */
export function normalizeMath(src: string): string {
  return src
    .split(/(```[\s\S]*?```|`[^`\n]*`)/g)
    .map((part, i) => {
      if (i % 2 === 1) return part;
      return part
        .replace(/\\\[([\s\S]+?)\\\]/g, (m: string, f: string, at: number) => (isFormula(f, part.slice(0, at), part.slice(at + m.length)) ? `\n$$\n${f.trim()}\n$$\n` : m))
        .replace(/\\\((.+?)\\\)/g, (_m, f: string) => `$${f.trim()}$`);
    })
    .join('');
}

export function renderMarkdown(src: string, cite?: CiteResolver): string {
  currentCite = cite ?? null;
  held = { token: Array.from(crypto.getRandomValues(new Uint32Array(4)), (n) => n.toString(36)).join(''), parts: [] };
  try {
    return sanitizeAnswer(md.parse(normalizeMath(src), { async: false }) as string);
  } finally {
    currentCite = null;
    held = { token: '', parts: [] };
  }
}

/** Text in Abschnitte zerlegen: normale Markdown-Teile und besondere Code-Blöcke */
export type MdSegment = { kind: 'md'; text: string } | { kind: 'mermaid' | 'html' | 'svg'; code: string };

export function splitSpecialBlocks(src: string): MdSegment[] {
  const out: MdSegment[] = [];
  const re = /^```(mermaid|html|svg)[^\n]*\n([\s\S]*?)\n```[ \t]*$/gm;
  let last = 0;
  for (const m of src.matchAll(re)) {
    if (m.index! > last) out.push({ kind: 'md', text: src.slice(last, m.index) });
    out.push({ kind: m[1] as 'mermaid' | 'html' | 'svg', code: m[2]! });
    last = m.index! + m[0].length;
  }
  if (last < src.length) out.push({ kind: 'md', text: src.slice(last) });
  return out.filter((s) => s.kind !== 'md' || s.text.trim());
}

export const Markdown = memo(function Markdown({ text, className, cite, onCite }: { text: string; className?: string; cite?: CiteResolver; onCite?(raw: string): void }) {
  const segments = useMemo(() => splitSpecialBlocks(text), [text]);
  const onClick = (e: MouseEvent<HTMLDivElement>) => {
    const a = (e.target as HTMLElement).closest?.('a.cite') as HTMLAnchorElement | null;
    if (!a) return;
    e.preventDefault();
    const raw = a.dataset.cite;
    if (raw) onCite?.(raw);
  };
  return (
    <div className={`md ${className ?? ''}`} onClick={onClick}>
      {segments.map((s, i) =>
        s.kind === 'md' ? (
          <MdPart key={i} text={s.text} cite={cite} />
        ) : s.kind === 'mermaid' ? (
          <MermaidBlock key={i} code={s.code} />
        ) : (
          <HtmlBlock key={i} code={s.code} lang={s.kind} />
        ),
      )}
    </div>
  );
});

function MdPart({ text, cite }: { text: string; cite?: CiteResolver }) {
  const html = useMemo(() => renderMarkdown(text, cite), [text, cite]);
  const ref = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    // Vorherige Werkzeugleisten entfernen, bevor wir sie sauber neu anhängen
    for (const old of root.querySelectorAll('.md-code-bar, .md-table-bar')) old.remove();

    for (const pre of root.querySelectorAll('pre')) {
      const code = pre.querySelector('code');
      const raw = (code?.textContent ?? pre.textContent ?? '').replace(/\n$/, '');
      if (!raw.trim()) continue;
      const lang = /language-([a-z0-9_+-]+)/i.exec(code?.className ?? '')?.[1] ?? '';
      const bar = document.createElement('div');
      bar.className = 'md-code-bar';
      const tag = document.createElement('span');
      tag.className = 'md-code-lang';
      tag.textContent = lang || 'Code';
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'quiet-btn md-bar-btn';
      btn.textContent = 'Kopieren';
      btn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(raw).then(() => {
          btn.textContent = 'Kopiert';
          setTimeout(() => {
            btn.textContent = 'Kopieren';
          }, 1500);
        });
      });
      bar.append(tag, btn);
      pre.parentNode?.insertBefore(bar, pre);
    }

    let tableIdx = 0;
    for (const table of root.querySelectorAll('table')) {
      const rows = tableRows(table);
      if (rows.length < 2) continue;
      tableIdx++;
      const bar = document.createElement('div');
      bar.className = 'md-table-bar';

      const copyBtn = document.createElement('button');
      copyBtn.type = 'button';
      copyBtn.className = 'quiet-btn md-bar-btn';
      copyBtn.textContent = 'Für Excel kopieren';
      copyBtn.addEventListener('click', () => {
        void navigator.clipboard?.writeText(rowsToTsv(rows)).then(() => {
          copyBtn.textContent = 'Für Excel kopiert';
          setTimeout(() => {
            copyBtn.textContent = 'Für Excel kopieren';
          }, 1500);
        });
      });

      const csvBtn = document.createElement('button');
      csvBtn.type = 'button';
      csvBtn.className = 'quiet-btn md-bar-btn';
      csvBtn.textContent = 'Als CSV';
      const name = `tabelle${tableIdx > 1 ? `-${tableIdx}` : ''}.csv`;
      csvBtn.addEventListener('click', () => triggerTextDownload(name, rowsToCsv(rows)));

      bar.append(copyBtn, csvBtn);
      table.parentNode?.insertBefore(bar, table.nextSibling);
    }
  }, [html]);

  return <div ref={ref} className="md-part" dangerouslySetInnerHTML={{ __html: html }} />;
}

// ───────────────────────── Mermaid ─────────────────────────

let mermaidLoader: Promise<typeof import('mermaid').default> | null = null;
let mermaidSeq = 0;

// Kreide-Graustufen als feste Werte: Mermaid kann light-dark() aus den Tokens nicht lesen.
const KREIDE = {
  light: { bg: '#FBFAF8', wash1: '#F2F1EE', wash2: '#EBEAE7', line: '#E3E2DD', line2: '#8F8E88', ink: '#151513', ink2: '#5F5E58' },
  dark: { bg: '#0C0C0B', wash1: '#191918', wash2: '#212120', line: '#2A2A28', line2: '#5E5E58', ink: '#EDECE8', ink2: '#A09F98' },
};

async function loadMermaid() {
  mermaidLoader ??= import('mermaid').then((m) => m.default);
  const mermaid = await mermaidLoader;
  const dark = document.documentElement.dataset.theme === 'dark';
  const k = dark ? KREIDE.dark : KREIDE.light;
  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    // Diese Einstellungen darf ein Diagramm weder per %%{init}%% noch per Frontmatter ändern
    secure: ['secure', 'securityLevel', 'startOnLoad', 'maxTextSize', 'suppressErrorRendering', 'maxEdges', 'themeCSS', 'fontFamily', 'altFontFamily', 'dompurifyConfig'],
    // Sonst bleibt bei Fehlern ein Fehlerbild unten in der Seite stehen
    suppressErrorRendering: true,
    theme: 'base',
    fontFamily: "'Hanken Grotesk', system-ui, sans-serif",
    themeVariables: {
      darkMode: dark,
      background: k.wash1,
      primaryColor: k.wash2,
      primaryTextColor: k.ink,
      primaryBorderColor: k.line2,
      secondaryColor: k.wash1,
      tertiaryColor: k.bg,
      lineColor: k.ink2,
      textColor: k.ink,
      noteBkgColor: k.wash2,
      noteTextColor: k.ink,
      noteBorderColor: k.line2,
      fontSize: '15px',
    },
  });
  return mermaid;
}

/**
 * Fertiges Diagramm vor dem Einsetzen entschärfen: Mermaids eigene Prüfung lässt in Beschriftungen
 * Formulare, <style> und beliebige Links stehen. Überdecken kann das Diagramm nichts (contain: paint).
 */
export function sanitizeDiagram(svg: string): DocumentFragment {
  const box = document.createElement('template');
  box.innerHTML = svg;
  const root = box.content;
  // Das <style> direkt unter <svg> ist Mermaids eigenes, auf dieses Diagramm beschränktes
  const own = root.querySelector('svg > style');
  for (const el of root.querySelectorAll(FORBID_TAGS.join(','))) if (el !== own) el.remove();
  for (const el of root.querySelectorAll('*')) {
    for (const a of [...el.attributes]) {
      if (a.localName === 'href' && el.localName === 'a') {
        const kind = linkKind(a.value);
        if (!kind) el.removeAttributeNode(a);
        else if (kind === 'extern') {
          el.setAttribute('target', '_blank');
          el.setAttribute('rel', 'noopener noreferrer');
        }
      } else if ((a.localName === 'src' || (a.localName === 'href' && el.localName === 'image')) && !/^data:image\//i.test(a.value)) el.removeAttributeNode(a);
      else if (a.name === 'data-cite') el.removeAttributeNode(a);
    }
    // Keine vorgetäuschten Quellenmarken
    el.classList.remove('cite');
  }
  return root;
}

export function MermaidBlock({ code }: { code: string }) {
  const ref = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const [showCode, setShowCode] = useState(false);
  const theme = typeof document !== 'undefined' ? document.documentElement.dataset.theme : 'light';
  useEffect(() => {
    let alive = true;
    setError(null);
    void loadMermaid()
      .then(async (mermaid) => {
        const { svg } = await mermaid.render(`mermaid-${++mermaidSeq}`, code);
        if (alive && ref.current) ref.current.replaceChildren(sanitizeDiagram(svg));
      })
      .catch((e) => alive && setError((e as Error)?.message ?? String(e)));
    return () => {
      alive = false;
    };
  }, [code, theme]);
  return (
    <figure className="diagram">
      {!error && !showCode && <div ref={ref} className="diagram-svg" role="img" aria-label="Diagramm" />}
      {(error || showCode) && (
        <pre className="code">
          <code>{code}</code>
        </pre>
      )}
      <figcaption>
        {error ? <span className="quiet small">Das Diagramm konnte nicht gezeichnet werden: {error.split('\n')[0]}</span> : null}
        {!error && (
          <button type="button" className="link small" onClick={() => setShowCode(!showCode)}>
            {showCode ? 'Diagramm zeigen' : 'Quelltext zeigen'}
          </button>
        )}
      </figcaption>
    </figure>
  );
}

// ───────────────────────── HTML/SVG-Vorschau ─────────────────────────

export function HtmlBlock({ code, lang }: { code: string; lang: 'html' | 'svg' }) {
  const [mode, setMode] = useState<'preview' | 'code'>('preview');
  const [height, setHeight] = useState(160);
  const frame = useRef<HTMLIFrameElement>(null);
  const id = useId();
  const doc = lang === 'svg' ? `<!doctype html><html><body style="margin:0">${code}</body></html>` : code;

  useEffect(() => {
    if (mode !== 'preview') return;
    const post = () => frame.current?.contentWindow?.postMessage({ type: 'render', html: doc }, '*');
    const onMsg = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      const d = e.data as { type?: string; value?: number };
      if (d?.type === 'ready') post();
      if (d?.type === 'height' && typeof d.value === 'number') setHeight(Math.min(900, Math.max(40, d.value)));
    };
    window.addEventListener('message', onMsg);
    post();
    return () => window.removeEventListener('message', onMsg);
  }, [doc, mode]);

  return (
    <figure className="html-block">
      <div className="html-toggle tabs is-small" role="tablist" aria-label={lang === 'svg' ? 'SVG' : 'HTML'}>
        <button type="button" role="tab" aria-selected={mode === 'preview'} aria-controls={`${id}-p`} className={`tab${mode === 'preview' ? ' is-active' : ''}`} onClick={() => setMode('preview')}>
          Vorschau
        </button>
        <button type="button" role="tab" aria-selected={mode === 'code'} aria-controls={`${id}-p`} className={`tab${mode === 'code' ? ' is-active' : ''}`} onClick={() => setMode('code')}>
          Code
        </button>
      </div>
      <div id={`${id}-p`} role="tabpanel">
        {mode === 'preview' ? (
          <iframe
            ref={frame}
            className="html-frame"
            title={lang === 'svg' ? 'SVG-Vorschau' : 'HTML-Vorschau'}
            sandbox="allow-scripts"
            src="/sandbox/html"
            style={{ height }}
            onLoad={() => frame.current?.contentWindow?.postMessage({ type: 'render', html: doc }, '*')}
          />
        ) : (
          <pre className="code">
            <code>{code}</code>
          </pre>
        )}
      </div>
    </figure>
  );
}
