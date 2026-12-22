/** Word-Dateien mit docx-preview zeichnen, abgeschottet im Shadow DOM, damit die Formate des Dokuments nicht in die App laufen. */
import { renderAsync } from 'docx-preview';
import { useEffect, useRef, useState } from 'react';
import { app } from '../../state/app';
import { useAsync } from '../hooks';
import { Markdown } from '../Markdown';
import { newMarks } from './marks';
import { type OnSelect, quoteForChat } from './OfficePreview';

const STYLE = `
:host { display: block; }
.docx-wrapper { font-family: Calibri, Carlito, 'Segoe UI', Arial, sans-serif; background: none; padding: 0; display: flex; flex-flow: column; align-items: center; }
.docx-wrapper > section.docx { box-shadow: 0 0 0 1px #0002, 0 2px 8px #0002; margin-bottom: 16px; color: #000; }
.docx ins { text-decoration: underline; text-decoration-thickness: 2px; }
.docx del { opacity: .6; }
.docx .is-changed { box-shadow: -10px 0 0 -7px #151513; background: #1515130d; }
.docx-comment-ref { font: 600 10px/1 system-ui, sans-serif; background: #151513; color: #fff; border-radius: 4px; padding: 2px 4px; margin: 0 2px; vertical-align: super; cursor: help; }
.docx-comment-popover { color: #151513; font: 13px/1.45 system-ui, sans-serif; border-radius: 6px; text-indent: 0; text-align: left; }
.docx-comment-ref:focus ~ .docx-comment-popover { display: block; }
::highlight(docx-comments) { background-color: #15151326; }
@media (prefers-reduced-motion: no-preference) { .is-new { animation: neu 1.6s ease-out; } }
@keyframes neu { from { background: #15151355; } }
`;

/** Absatztext ohne Leerraum und ohne eingeblendete Kommentare; Gegenstück: paragraphKeys in @bh/documents */
function keyOf(p: Element): string {
  const c = p.cloneNode(true) as Element;
  for (const x of c.querySelectorAll('p, .docx-comment-ref, .docx-comment-popover')) x.remove();
  return (c.textContent ?? '').replace(/[\s\u00AD\u2010\u2011]/g, '');
}

function markChanges(body: HTMLElement, before: string[]): { el: Element; key: string }[] {
  const left = new Map<string, number>();
  for (const k of before) left.set(k, (left.get(k) ?? 0) + 1);
  const all = [...body.querySelectorAll('article p')].filter((p) => !p.closest('.docx-comment-popover')).map((el) => ({ el, key: keyOf(el) })).filter((x) => x.key);
  const hits = all.filter(({ key }) => {
    const n = left.get(key) ?? 0;
    if (n) left.set(key, n - 1);
    return !n;
  });
  // Fast alles neu: eine Markierung überall sagt nichts mehr
  if (hits.length > 20 && hits.length > all.length * 0.6) return [];
  for (const { el } of hits) el.classList.add('is-changed');
  return hits;
}

/** Verweise aus dem Dokument nur ins Web oder als E-Mail, nie als Skript und nie im selben Tab */
function tameLinks(body: HTMLElement): void {
  for (const a of body.querySelectorAll('a')) {
    const href = a.getAttribute('href') ?? '';
    if (/^(https?:|mailto:)/i.test(href)) {
      a.target = '_blank';
      a.rel = 'noopener noreferrer';
    } else a.removeAttribute('href');
  }
}

export function WordView({ path, data, before, onSelect }: { path: string; data: ArrayBuffer; before?: string[]; onSelect: OnSelect }) {
  const host = useRef<HTMLDivElement>(null);
  const seen = useRef<ReadonlySet<string>>(new Set());
  const [error, setError] = useState(false);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let alive = true;
    const el = host.current!;
    const shadow = el.shadowRoot ?? el.attachShadow({ mode: 'open' });
    const next = document.createElement('div');
    const styles = document.createElement('div');
    const body = document.createElement('div');
    const own = document.createElement('style');
    own.textContent = STYLE;
    next.append(styles, own, body);
    void renderAsync(data, body, styles, { ignoreFonts: true, ignoreLastRenderedPageBreak: false, useBase64URL: true, renderAltChunks: false, renderChanges: true, renderComments: true })
      .then(() => {
        if (!alive) return;
        tameLinks(body);
        body.querySelectorAll<HTMLElement>('.docx-comment-ref').forEach((r, i) => {
          r.textContent = `K${i + 1}`;
          r.tabIndex = 0;
          r.setAttribute('aria-label', `Kommentar ${i + 1}`);
        });
        const marks = before ? markChanges(body, before) : [];
        // Erst fertig zeichnen, dann austauschen: so flackert nichts und die Stelle bleibt stehen
        shadow.replaceChildren(next);
        setReady(true);
        setError(false);
        const fresh = new Set(newMarks(seen.current, marks.map((m) => m.key)));
        seen.current = new Set(marks.map((m) => m.key));
        const added = marks.filter((m) => fresh.has(m.key));
        for (const m of added) m.el.classList.add('is-new');
        added[0]?.el.scrollIntoView({ block: 'center', behavior: 'smooth' });
        fit();
      })
      .catch(() => alive && setError(true));

    const fit = () => {
      const page = body.querySelector<HTMLElement>('section.docx');
      if (!page) return;
      body.style.setProperty('zoom', '1');
      const width = page.offsetWidth;
      if (width) body.style.setProperty('zoom', String(Math.min(1.25, el.clientWidth / (width + 4))));
    };
    const ro = new ResizeObserver(fit);
    ro.observe(el);
    return () => {
      alive = false;
      ro.disconnect();
    };
  }, [data, before]);

  const pick = () => {
    // Chromium liefert die Auswahl im Shadow DOM über den ShadowRoot, andere Browser über das Dokument
    const root = host.current?.shadowRoot as (ShadowRoot & { getSelection?: () => Selection | null }) | null | undefined;
    const text = (root?.getSelection?.() ?? getSelection())?.toString().trim();
    if (text) onSelect(`Stelle ${quoteForChat(text)}`);
  };
  if (error) return <TextFallback path={path} />;
  return (
    <>
      {!ready && <p className="quiet">Wird geladen …</p>}
      <div ref={host} className="live-word" onPointerUp={pick} />
    </>
  );
}

function TextFallback({ path }: { path: string }) {
  const { data } = useAsync(() => app.extractText(path), [path]);
  return (
    <>
      <p className="quiet small">Das Layout dieser Datei kann ich hier nicht zeigen, deshalb nur den Text.</p>
      {data && <Markdown text={data.text} className="preview-doc" />}
    </>
  );
}
