/**
 * Importierte Nachricht (aus einer fremden Sitzungsdatei): wörtlich als reiner Text, ohne Markdown, ohne HTML,
 * ohne Anhangskärtchen. Werkzeugaufrufe und -ergebnisse vollständig; lange Texte stecken hinter einem Aufklapper.
 * So sieht die empfangende Person alles, was das Modell aus der Datei bekommt.
 */
import { ArrowSquareIn } from '@phosphor-icons/react';
import { app } from '../../state/app';
import type { ConvItem } from '../../state/conversation';

type Item = Extract<ConvItem, { kind: 'imported' }>;

/** Ab dieser Länge (Zeichen oder Zeilen) wird ein Text zugeklappt gezeigt – nie gekürzt */
const LONG_CHARS = 1500;
const LONG_LINES = 24;

function Verbatim({ text, label }: { text: string; label: string }) {
  if (!text) return null;
  const long = text.length > LONG_CHARS || text.split('\n').length > LONG_LINES;
  if (!long) return <pre className="imported-text">{text}</pre>;
  return (
    <details className="imported-long">
      <summary>
        {label} ({text.length.toLocaleString('de-DE')} Zeichen) anzeigen
      </summary>
      <pre className="imported-text">{text}</pre>
    </details>
  );
}

function Images({ images }: { images: string[] }) {
  if (!images.length) return null;
  return (
    <div className="imported-images">
      {images.map((src, i) => (
        <button key={i} type="button" className="image-btn" aria-label={`Bild ${i + 1} groß anzeigen`} onClick={() => app.openDialog({ type: 'image', src, title: `Bild ${i + 1}` })}>
          <img src={src} alt={`Bild ${i + 1}`} />
        </button>
      ))}
    </div>
  );
}

export function ImportedMessage({ item }: { item: Item }) {
  const who = item.role === 'user' ? 'Nutzer' : item.role === 'assistant' ? 'Assistent' : `Werkzeugergebnis${item.toolName ? ` (${item.toolName})` : ''}`;
  return (
    <div className={`imported-msg is-${item.role}`}>
      <p className="imported-label">
        <ArrowSquareIn size={14} aria-hidden />
        Importiert · {who}
      </p>
      {item.reasoning && (
        <details className="reasoning">
          <summary>Denkprozess</summary>
          <pre className="imported-text">{item.reasoning}</pre>
        </details>
      )}
      <Verbatim text={item.text} label={item.role === 'tool' ? 'Ergebnis' : 'Text'} />
      <Images images={item.images} />
      {item.calls?.map((c, i) => (
        <div key={i} className="imported-call">
          <p className="imported-call-name">Aufruf: {c.name}</p>
          <Verbatim text={c.arguments} label="Eingabe" />
        </div>
      ))}
    </div>
  );
}
