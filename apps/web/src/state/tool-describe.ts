/**
 * Werkzeugzeilen in Klartext: Verb + Objekt („Liest **Angebot.xlsx**“).
 * Rein funktional; die Icons wählt die Oberfläche anhand von `icon`.
 */
import type { ToolEntry } from '../agent/protocol';

export type ToolIcon =
  | 'read' | 'list' | 'find' | 'search' | 'edit' | 'write' | 'move' | 'mkdir' | 'delete' | 'document' | 'form'
  | 'python' | 'shell' | 'todo' | 'ask' | 'task' | 'plan' | 'skill' | 'memory' | 'web' | 'fetch' | 'knowledge' | 'mcp' | 'toolsearch' | 'job' | 'image' | 'other';

export interface ToolDescription {
  icon: ToolIcon;
  verb: string;
  object?: string;
  suffix?: string;
}

const base = (p: unknown): string => {
  const s = String(p ?? '').replace(/\\/g, '/');
  const parts = s.split('/').filter(Boolean);
  return parts[parts.length - 1] ?? s;
};

const str = (v: unknown): string => (typeof v === 'string' ? v : v === undefined || v === null ? '' : String(v));
const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export function describeTool(entry: ToolEntry): ToolDescription {
  const call = entry.call;
  const name = call?.name ?? 'Werkzeug';
  const i = (call?.input ?? {}) as Record<string, unknown>;
  const r = entry.result;
  const filesFound = r?.display?.type === 'files' ? r.display.paths.length : undefined;

  switch (name) {
    case 'Read':
      return { icon: 'read', verb: 'Liest', object: base(i.path), suffix: i.pages ? `Seiten ${str(i.pages)}` : i.sheet ? `Blatt ${str(i.sheet)}` : undefined };
    case 'List':
      return i.path && !['.', './', '/'].includes(str(i.path)) ? { icon: 'list', verb: 'Sieht sich den Ordner', object: str(i.path), suffix: 'an' } : { icon: 'list', verb: 'Sieht sich den Arbeitsordner an' };
    case 'Glob':
      return { icon: 'find', verb: 'Sucht Dateien nach dem Muster', object: str(i.pattern), suffix: filesFound !== undefined ? `${plural(filesFound, 'Treffer', 'Treffer')}` : undefined };
    case 'Grep':
      return { icon: 'search', verb: 'Sucht nach', object: str(i.pattern), suffix: filesFound !== undefined ? `in ${plural(filesFound, 'Datei', 'Dateien')} gefunden` : i.path ? `in ${str(i.path)}` : undefined };
    case 'SemanticSearch':
      return { icon: 'search', verb: 'Durchsucht die Inhalte nach', object: str(i.query) };
    case 'Edit':
      return { icon: 'edit', verb: 'Ändert', object: base(i.path) };
    case 'MultiEdit':
      return { icon: 'edit', verb: 'Ändert', object: base(i.path), suffix: Array.isArray(i.edits) ? `an ${plural(i.edits.length, 'Stelle', 'Stellen')}` : undefined };
    case 'Write': {
      const created = r?.display?.type === 'diff' && !r.display.before;
      return { icon: 'write', verb: created ? 'Legt' : 'Schreibt', object: base(i.path), suffix: created ? 'an' : undefined };
    }
    case 'Move':
      return { icon: 'move', verb: 'Verschiebt', object: base(i.from), suffix: `nach ${str(i.to)}` };
    case 'Mkdir':
      return { icon: 'mkdir', verb: 'Legt den Ordner', object: str(i.path), suffix: 'an' };
    case 'Delete': {
      const paths = Array.isArray(i.paths) ? i.paths : [];
      return paths.length === 1
        ? { icon: 'delete', verb: 'Verschiebt', object: base(paths[0]), suffix: 'in den Papierkorb' }
        : { icon: 'delete', verb: 'Verschiebt', object: plural(paths.length, 'Eintrag', 'Einträge'), suffix: 'in den Papierkorb' };
    }
    case 'CreateDocument':
      return { icon: 'document', verb: 'Erstellt', object: base(i.path) };
    case 'SlidesEdit': {
      const n = [i.replace, i.insert, i.delete].reduce((sum: number, l) => sum + (Array.isArray(l) ? l.length : 0), 0);
      return { icon: 'document', verb: i.design || i.template ? 'Gestaltet um:' : 'Baut um:', object: base(i.path), suffix: n ? `· ${plural(n, 'Folie', 'Folien')}` : undefined };
    }
    case 'DocumentView':
      return { icon: 'read', verb: 'Sieht sich an:', object: base(i.path), suffix: i.pages ? `· Seite ${str(i.pages)}` : undefined };
    case 'OfficeScript':
      return { icon: 'document', verb: 'Arbeitet in', object: base(i.path), suffix: i.description ? `· ${str(i.description)}` : undefined };
    case 'OfficeEdit':
      return { icon: 'document', verb: 'Ändert', object: base(i.path), suffix: i.track_changes ? 'mit Änderungsverfolgung' : undefined };
    case 'Batch':
      return { icon: 'task', verb: 'Bearbeitet einzeln', object: Array.isArray(i.paths) ? plural(i.paths.length, 'Datei', 'Dateien') : str(i.pattern), suffix: `für ${base(i.output_path)}` };
    case 'BatchItem':
      return { icon: 'document', verb: 'Bearbeitet', object: base(i.path) };
    case 'InvoiceRead':
      return { icon: 'read', verb: 'Prüft E-Rechnungen:', object: Array.isArray(i.paths) ? (i.paths.length === 1 ? base(i.paths[0]) : plural(i.paths.length, 'Datei', 'Dateien')) : str(i.pattern) };
    case 'InvoiceExport':
      return { icon: 'document', verb: 'Schreibt E-Rechnungen in', object: base(i.output_path) };
    case 'PdfOcr':
      return { icon: 'read', verb: 'Macht Scans durchsuchbar:', object: Array.isArray(i.paths) ? (i.paths.length === 1 ? base(i.paths[0]) : plural(i.paths.length, 'PDF', 'PDFs')) : str(i.pattern) };
    case 'PdfExport':
      return { icon: 'document', verb: 'Speichert als PDF:', object: Array.isArray(i.paths) ? (i.paths.length === 1 ? base(i.paths[0]) : plural(i.paths.length, 'Datei', 'Dateien')) : str(i.pattern) };
    case 'Calendar':
      return { icon: 'document', verb: 'Erstellt Termine in', object: base(i.output_path) };
    case 'PdfFormFields':
      return { icon: 'form', verb: 'Liest die Formularfelder aus', object: base(i.path) };
    case 'PdfFormFill':
      return { icon: 'form', verb: 'Füllt das Formular', object: base(i.path), suffix: 'aus' };
    case 'Compare':
      return { icon: 'search', verb: 'Vergleicht', object: base(i.old_path), suffix: `mit ${base(i.new_path)}` };
    case 'PdfPages':
      return { icon: 'document', verb: 'Stellt', object: base(i.output_path), suffix: `aus ${plural(Array.isArray(i.sources) ? i.sources.length : 0, 'Quelle', 'Quellen')} zusammen` };
    case 'MailMerge':
      return { icon: 'document', verb: 'Füllt die Vorlage', object: base(i.template), suffix: `mit ${base(i.data)}` };
    case 'Unpack': {
      const paths = Array.isArray(i.paths) ? i.paths : [];
      return { icon: 'move', verb: 'Entpackt', object: paths.length === 1 ? base(paths[0]) : plural(paths.length, 'Datei', 'Dateien') };
    }
    case 'Zip':
      return { icon: 'write', verb: 'Packt', object: base(i.output_path) };
    case 'Copy':
      return { icon: 'move', verb: 'Kopiert', object: base(i.from), suffix: `nach ${str(i.to)}` };
    case 'Python':
      return { icon: 'python', verb: i.run_in_background ? 'Python im Hintergrund:' : 'Python:', object: str(i.description) || str(i.code).split('\n')[0]!.slice(0, 60) || '…' };
    case 'Shell':
      return { icon: 'shell', verb: i.run_in_background ? 'Befehl im Hintergrund:' : 'Befehl:', object: str(i.description) || str(i.command).slice(0, 60) || '…' };
    case 'GenerateImage':
      return { icon: 'image', verb: 'Erzeugt das Bild', object: base(i.path ?? 'bild.png'), suffix: i.prompt ? `„${str(i.prompt).slice(0, 50)}“` : undefined };
    case 'DrawImage':
      return { icon: 'image', verb: 'Zeichnet die Grafik', object: base(i.path) };
    case 'ToolSearch':
      return { icon: 'toolsearch', verb: 'Lädt Werkzeuge für', object: str(i.query) || '…' };
    case 'JobOutput':
      return { icon: 'job', verb: 'Holt die Ausgabe der Hintergrundaufgabe', object: str(i.id) };
    case 'JobStop':
      return { icon: 'job', verb: 'Beendet die Hintergrundaufgabe', object: str(i.id) };
    case 'NotebookEdit':
      return { icon: 'edit', verb: 'Ändert das Notebook', object: base(i.path ?? i.notebook_path) };
    case 'McpResource':
      return i.action === 'read' ? { icon: 'mcp', verb: 'Liest', object: `${str(i.server)}: ${str(i.uri)}` } : { icon: 'mcp', verb: 'Listet die Ressourcen', suffix: i.server ? `von ${str(i.server)}` : 'der Firmensysteme' };
    case 'Todo':
      return { icon: 'todo', verb: 'Aktualisiert die Aufgabenliste' };
    case 'Ask':
      return { icon: 'ask', verb: 'Fragt nach' };
    case 'Task':
      return i.agent ? { icon: 'task', verb: `Agent ${str(i.agent)}:`, object: str(i.description) } : { icon: 'task', verb: 'Unteragent', object: str(i.description) };
    case 'ExitPlanMode':
      return { icon: 'plan', verb: 'Legt einen Plan zur Freigabe vor' };
    case 'Skill':
      return { icon: 'skill', verb: 'Lädt den Skill', object: str(i.name) };
    case 'Memory': {
      const a = str(i.action);
      const verb = a === 'save' ? 'Merkt sich' : a === 'delete' ? 'Vergisst' : a === 'view' ? 'Liest im Gedächtnis' : 'Sieht ins Gedächtnis';
      return { icon: 'memory', verb, object: str(i.name) || undefined };
    }
    case 'Research':
      return i.resume ? { icon: 'search', verb: 'Setzt die Recherche fort', object: str(i.question) } : { icon: 'search', verb: 'Recherchiert gründlich:', object: str(i.question) };
    case 'WebSearch':
      return { icon: 'web', verb: 'Sucht im Web nach', object: str(i.query) };
    case 'WebFetch':
      return { icon: 'fetch', verb: 'Ruft die Seite', object: str(i.url).replace(/^https?:\/\//, '').slice(0, 80), suffix: 'ab' };
    case 'BrowserOpen':
      return { icon: 'web', verb: 'Öffnet im Browser', object: str(i.url).replace(/^https?:\/\//, '').slice(0, 80) };
    case 'BrowserRead':
      return { icon: 'fetch', verb: 'Liest die Seite im Browser', suffix: [i.tab && `Tab ${str(i.tab)}`, i.search && `nach „${str(i.search)}“`].filter(Boolean).join(' ') || undefined };
    case 'BrowserAct': {
      const verbs: Record<string, string> = { click: 'Klickt im Browser', type: 'Tippt im Browser', select: 'Wählt im Browser aus', key: 'Drückt im Browser eine Taste', scroll: 'Scrollt im Browser', wait: 'Wartet im Browser' };
      const verb = verbs[str(i.action)] ?? 'Bedient den Browser';
      if (i.action !== 'click') return { icon: 'web', verb, object: str(i.text).slice(0, 60) || undefined };
      // Die Kennung sagt dem Nutzer nichts; die Beschriftung steht erst im Ergebnis
      const label = /^Geklickt: .*?„(.+)“\.$/m.exec(str(r?.content))?.[1];
      return { icon: 'web', verb: label ? 'Klickt im Browser auf' : verb, object: label };
    }
    case 'BrowserFill':
      return { icon: 'edit', verb: 'Füllt im Browser das Formular aus', suffix: Array.isArray(i.fields) ? `(${i.fields.length} ${i.fields.length === 1 ? 'Feld' : 'Felder'})` : undefined };
    case 'BrowserTable':
      return { icon: 'web', verb: 'Speichert die Tabelle aus dem Browser in', object: str(i.path).split('/').pop() };
    case 'BrowserWrite':
      return { icon: 'edit', verb: 'Schreibt in die Seite im Browser' };
    case 'BrowserDownload':
      return { icon: 'web', verb: 'Lädt aus dem Browser herunter:', object: str(i.path).split('/').pop() || str(i.url).replace(/^https?:\/\//, '').slice(0, 60) || undefined };
    case 'BrowserUpload': {
      const list = Array.isArray(i.paths) ? i.paths : i.path ? [i.path] : [];
      return { icon: 'write', verb: 'Lädt im Browser hoch:', object: list.length === 1 ? base(list[0]) : list.length > 1 ? plural(list.length, 'Datei', 'Dateien') : undefined };
    }
    case 'KnowledgeSearch':
      return { icon: 'knowledge', verb: 'Durchsucht das Wissen nach', object: str(i.query) };
    case 'KnowledgeRead':
      return { icon: 'knowledge', verb: 'Liest im Wissen', object: str(i.entry) || str(i.base) };
    case 'KnowledgeSave':
      return { icon: 'knowledge', verb: 'Speichert', object: str(i.title), suffix: i.base ? `in ${str(i.base)}` : undefined };
    default:
      if (name.startsWith('mcp__')) return { icon: 'mcp', verb: call?.label ?? name.replace(/^mcp__/, '').replace(/__/g, ': ') };
      return { icon: 'other', verb: call?.label ?? name, object: call?.title || undefined };
  }
}

/** Mehrere erfolgreiche Lesezugriffe hintereinander werden zu einer Zeile gebündelt. */
export type ToolRow = { kind: 'single'; entry: ToolEntry } | { kind: 'reads'; entries: ToolEntry[] };

export function bundleReads(entries: ToolEntry[]): ToolRow[] {
  const rows: ToolRow[] = [];
  let run: ToolEntry[] = [];
  const flush = () => {
    if (run.length >= 2) rows.push({ kind: 'reads', entries: run });
    else for (const e of run) rows.push({ kind: 'single', entry: e });
    run = [];
  };
  for (const e of entries) {
    const bundlable = e.call?.name === 'Read' && !!e.result?.ok;
    if (bundlable) run.push(e);
    else {
      flush();
      rows.push({ kind: 'single', entry: e });
    }
  }
  flush();
  return rows;
}

export function formatDuration(ms: number | undefined): string {
  if (ms === undefined) return '';
  if (ms < 1000) return `${Math.max(0.1, ms / 1000).toFixed(1).replace('.', ',')} s`;
  if (ms < 60_000) return `${(ms / 1000).toFixed(1).replace('.', ',')} s`;
  const m = Math.floor(ms / 60_000);
  const s = Math.round((ms % 60_000) / 1000);
  return `${m} min ${s} s`;
}

export function formatTokens(n: number): string {
  if (n < 1000) return String(n);
  if (n < 1_000_000) return `${(n / 1000).toFixed(n < 10_000 ? 1 : 0).replace('.', ',')} Tsd.`;
  return `${(n / 1_000_000).toFixed(1).replace('.', ',')} Mio.`;
}
