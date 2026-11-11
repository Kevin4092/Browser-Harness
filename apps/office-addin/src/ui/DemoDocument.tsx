import type { OfficeHost } from '../office/host.js';
import { MockExcel, MockMail, MockPowerPoint, MockWord } from '../office/mock.js';
import { colToLetters } from '../office/a1.js';

/** Schreibgeschützte Ansicht des simulierten Dokuments (nur im Demo-Modus) */
export function DemoDocument({ host }: { host: OfficeHost; version: number }) {
  if (host.word instanceof MockWord) {
    const snap = host.word.snapshotAll();
    const shown = new Set<number>();
    return (
      <div className="demo-doc" aria-label="Simuliertes Dokument">
        {host.word.tracking !== 'Off' && <p style={{ color: 'var(--einfuegen)' }}>Änderungen werden nachverfolgt.</p>}
        {snap.paragraphs.map((p) => {
          if (p.tableIndex !== undefined) {
            if (shown.has(p.tableIndex)) return null;
            shown.add(p.tableIndex);
            return (
              <table key={p.index}>
                <tbody>
                  {snap.tables[p.tableIndex]!.values.map((r, i) => (
                    <tr key={i}>{r.map((c, j) => <td key={j}>{c}</td>)}</tr>
                  ))}
                </tbody>
              </table>
            );
          }
          if (p.headingLevel > 0) return <h3 key={p.index}>{p.text}</h3>;
          if (p.isListItem) return <ul key={p.index}><li>{p.text}</li></ul>;
          return <p key={p.index}>{p.text}</p>;
        })}
        {host.word.comments.map((c, i) => (
          <p key={i} style={{ color: 'var(--tinte-2)' }}>Kommentar zu „{c.find}“: {c.text}</p>
        ))}
      </div>
    );
  }
  if (host.excel instanceof MockExcel) {
    const x = host.excel;
    const name = x.active;
    const cells = x.sheetsMap.get(name)!;
    let rows = 0, cols = 0;
    for (const k of cells.keys()) {
      const [r, c] = k.split(',').map(Number) as [number, number];
      rows = Math.max(rows, r);
      cols = Math.max(cols, c);
    }
    return (
      <div className="demo-doc" aria-label="Simulierte Arbeitsmappe">
        <strong>{name}</strong>{x.charts.length > 0 && <span> · {x.charts.length} Diagramm</span>}
        <table>
          <thead><tr><th />{Array.from({ length: cols }, (_, j) => <th key={j}>{colToLetters(j + 1)}</th>)}</tr></thead>
          <tbody>
            {Array.from({ length: rows }, (_, i) => (
              <tr key={i}>
                <td>{i + 1}</td>
                {Array.from({ length: cols }, (_, j) => {
                  const c = cells.get(`${i + 1},${j + 1}`);
                  return <td key={j}>{c ? String(c.formula ?? c.value) : ''}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  }
  if (host.powerpoint instanceof MockPowerPoint) {
    return (
      <div className="demo-doc">
        {host.powerpoint.deck.map((s, i) => (
          <div key={i}>
            <h3>{i + 1}. {s.title}</h3>
            <ul>{s.bullets.map((b, j) => <li key={j}>{b}</li>)}</ul>
          </div>
        ))}
      </div>
    );
  }
  if (host.mail instanceof MockMail) {
    const m = host.mail;
    return (
      <div className="demo-doc">
        <h3>{m.info.subject}</h3>
        <p>Von {m.info.from}</p>
        <p style={{ whiteSpace: 'pre-wrap' }}>{m.info.body}</p>
        {m.displayed.map((d, i) => (
          <div key={i}>
            <h3>Antwortentwurf (nicht gesendet)</h3>
            <p style={{ whiteSpace: 'pre-wrap' }}>{d.body}</p>
          </div>
        ))}
      </div>
    );
  }
  return null;
}
