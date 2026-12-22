import DOMPurify from 'dompurify';
import 'katex/dist/katex.min.css';
import { Marked, type TokenizerAndRendererExtension } from 'marked';
import markedKatex from 'marked-katex-extension';
import { memo, type MouseEvent, useEffect, useId, useMemo, useRef, useState } from 'react';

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

const md = new Marked({ gfm: true, breaks: false });
md.use(markedKatex({ throwOnError: false, nonStandard: true, output: 'htmlAndMathml' }));
md.use({ extensions: [citeExtension] });

let hooked = false;
function ensureHooks() {
  if (hooked) return;
  hooked = true;
  // Links immer in neuem Tab, ohne Zugriff auf diese Seite
  DOMPurify.addHook('afterSanitizeAttributes', (node) => {
    if (node.tagName === 'A') {
      const href = node.getAttribute('href') ?? '';
      if (/^https?:/i.test(href)) {
        node.setAttribute('target', '_blank');
        node.setAttribute('rel', 'noopener noreferrer');
      }
    }
  });
  // Inline-Stile nur für KaTeX-Formeln (Höhen, Abstände), sonst nie
  DOMPurify.addHook('uponSanitizeAttribute', (node, data) => {
    if (data.attrName === 'style') data.keepAttr = !!(node as Element).closest?.('.katex');
  });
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
  ensureHooks();
  currentCite = cite ?? null;
  let html: string;
  try {
    html = md.parse(normalizeMath(src), { async: false }) as string;
  } finally {
    currentCite = null;
  }
  return DOMPurify.sanitize(html, {
    USE_PROFILES: { html: true, mathMl: true },
    FORBID_TAGS: ['style', 'form', 'input', 'button', 'iframe', 'object', 'embed'],
  });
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
  return <div className="md-part" dangerouslySetInnerHTML={{ __html: html }} />;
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
        if (alive && ref.current) ref.current.innerHTML = svg;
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
