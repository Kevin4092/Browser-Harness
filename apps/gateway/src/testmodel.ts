/**
 * Testmodell: eine regelbasierte Simulation ohne KI. Sie antwortet im OpenAI-Format
 * (Streaming mit tool_calls-Deltas und usage), damit die Web-App ohne GPU durchgetestet werden kann.
 * Sie ruft nur Werkzeuge auf, die im Request unter `tools` stehen.
 */
import type { ChatMessage, ToolCall } from '@bh/model-client';

export interface PlannedCall {
  name: string;
  args: Record<string, unknown>;
}

export interface Reply {
  think?: string;
  text?: string;
  calls?: PlannedCall[];
}

export const TEST_MODEL_HELP = `Ich bin das **Testmodell**, eine regelbasierte Simulation ohne KI. Ich verstehe nur einige feste Befehle, damit sich die Oberfläche ohne GPU ausprobieren lässt. Zum Beispiel:

- \`liste die Dateien\`
- \`suche nach "Rechnung"\`
- \`finde *.pdf\`
- \`lies notiz.txt\`
- \`erstelle notiz.txt mit Hallo Welt\`
- \`ersetze "alt" durch "neu" in notiz.txt\`
- \`lösche notiz.txt\`
- \`plane Umzug: Kisten packen, Möbel abbauen, Transporter mieten\`
- \`python: print(1 + 1)\`
- \`shell: ls -la\`
- \`websuche Wetter Hamburg\`
- \`frag mich ob ich Tee oder Kaffee möchte\`
- \`erstelle bericht.docx mit Quartalsübersicht\`
- \`vergleiche alt.docx mit neu.docx\`
- \`führe a.pdf und b.pdf zusammen in gesamt.pdf\`
- \`serienbrief vorlage.docx mit adressen.xlsx in Briefe\`
- \`entpacke unterlagen.zip\`
- \`prüfe e-rechnung rechnung.xml\` oder \`e-rechnungen *.xml in liste.xlsx\`
- \`mach scan.pdf durchsuchbar\`
- \`termin Kündigung am 2026-09-30 in fristen.ics\`
- \`stapel *.txt in liste.xlsx: Fasse den Inhalt zusammen\`
- \`unteragent: Fasse die Dateien zusammen\`

Im Planmodus lege ich einen kleinen Plan vor.`;

export function textOf(content: ChatMessage['content'] | undefined): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) return content.map((p) => (p.type === 'text' ? p.text : '')).join('\n');
  return '';
}

/**
 * Die Erkennungsmuster unten laufen auf dem Hauptthread und werden bei langen Eingaben oder langen Leerraumketten
 * quadratisch und schlimmer. Das Testmodell ist auch im Betrieb erreichbar, deshalb beides begrenzen.
 */
const MAX_TEXT = 32_000;
const MAX_INTENT_TEXT = 8_000;
const boundSpace = (t: string) => t.replace(/\s{21,}/g, (w) => w.slice(0, 20));

/** Entfernt eingeschleuste Systemhinweise aus der Nutzernachricht. */
function cleanUserText(input: string): string {
  const t = boundSpace(input.slice(0, MAX_TEXT));
  const stripped = t.replace(/<(system-reminder|system|context|environment|anweisungen|hinweise|ressource)[^>]*>[\s\S]*?<\/\1>/gi, '').trim();
  return (stripped || t).trim();
}

const Q = `["„“'«»]`;
const unq = (s: string) => s.replace(new RegExp(`^${Q}+|${Q}+$`, 'g'), '').trim();

type Intent =
  | { kind: 'python'; code: string; background?: boolean }
  | { kind: 'shell'; command: string; background?: boolean }
  | { kind: 'toolsearch'; query: string }
  | { kind: 'image'; prompt: string }
  | { kind: 'websearch'; query: string }
  | { kind: 'ask'; rest: string }
  | { kind: 'document'; path: string; format: string; markdown: string }
  | { kind: 'write'; path: string; content: string }
  | { kind: 'replace'; path: string; from: string; to: string; track?: boolean }
  | { kind: 'cell'; path: string; cell: string; value: string | number }
  | { kind: 'delete'; paths: string[] }
  | { kind: 'grep'; pattern: string; path?: string }
  | { kind: 'glob'; pattern: string }
  | { kind: 'list'; path: string }
  | { kind: 'read'; path: string; limit?: number }
  | { kind: 'plan'; text: string }
  | { kind: 'task'; prompt: string; agent?: string }
  /** Ein Werkzeugaufruf ohne Zwischenschritte */
  | { kind: 'tool'; name: string; args: Record<string, unknown>; text: string }
  | { kind: 'none' };

export function detectIntent(text: string): Intent {
  const t = boundSpace(text.slice(0, MAX_INTENT_TEXT)).trim();
  let m: RegExpMatchArray | null;

  if ((m = t.match(/^(?:male|zeichne|erstelle|generiere|erzeuge)\s+(?:mir\s+)?(?:ein(?:en)?\s+)?(?:bild|foto|grafik|illustration)\s+(?:von|mit|zu|über)\s+([\s\S]+)$/i))) return { kind: 'image', prompt: unq(m[1]!.replace(/[.!]$/, '')) };
  if ((m = t.match(/^im\s+hintergrund\s+(python|shell|bash)\s*:\s*([\s\S]+)$/i))) {
    return m[1]!.toLowerCase() === 'python' ? { kind: 'python', code: m[2]!.trim(), background: true } : { kind: 'shell', command: m[2]!.trim(), background: true };
  }
  if ((m = t.match(/^agent\s+([\p{L}\p{N}_-]+)\s*:\s*([\s\S]+)$/iu))) return { kind: 'task', agent: m[1]!, prompt: m[2]!.trim() };
  if ((m = t.match(/^werkzeug-?suche\s*:?\s+([\s\S]+)$/i))) return { kind: 'toolsearch', query: unq(m[1]!) };
  if ((m = t.match(/^python\s*:\s*([\s\S]+)$/i))) return { kind: 'python', code: m[1]!.trim() };
  if ((m = t.match(/^(?:shell|bash)\s*:\s*([\s\S]+)$/i))) return { kind: 'shell', command: m[1]!.trim() };
  if ((m = t.match(/^(?:web-?suche|suche\s+(?:im\s+)?(?:web|internet))\s*:?\s+([\s\S]+)$/i))) return { kind: 'websearch', query: unq(m[1]!) };
  if ((m = t.match(/^(?:unteragent|delegiere|recherchiere)\s*:?\s+([\s\S]+)$/i))) return { kind: 'task', prompt: m[1]!.trim() };
  if ((m = t.match(/^(?:frag|frage|fragen sie)\s+(?:mich|uns)\b\s*([\s\S]*)$/i))) return { kind: 'ask', rest: m[1]!.trim() };

  // Bürowerkzeuge mit einem Aufruf
  if ((m = t.match(/^vergleiche\s+(\S+\.\w+)\s+(?:mit|und)\s+(\S+\.\w+)/i))) {
    return { kind: 'tool', name: 'Compare', args: { old_path: unq(m[1]!), new_path: unq(m[2]!) }, text: 'Ich vergleiche die beiden Dateien.' };
  }
  if ((m = t.match(/^führe\s+([\s\S]+?)\s+zusammen\s+(?:in|zu)\s+(\S+\.pdf)/i))) {
    const sources = m[1]!.split(/\s*,\s*|\s+und\s+/i).map((p) => ({ path: unq(p) }));
    return { kind: 'tool', name: 'PdfPages', args: { sources, output_path: unq(m[2]!) }, text: 'Ich führe die Dateien zusammen.' };
  }
  if ((m = t.match(/^serienbrief\s+(\S+\.\w+)\s+mit\s+(\S+\.\w+)\s+in\s+(\S+)/i))) {
    return { kind: 'tool', name: 'MailMerge', args: { template: unq(m[1]!), data: unq(m[2]!), output_dir: unq(m[3]!) }, text: 'Ich fülle die Vorlage für jede Zeile der Tabelle.' };
  }
  if ((m = t.match(/^prüfe\s+(?:die\s+)?e-rechnung(?:en)?\s+(\S+)/i))) {
    const what = unq(m[1]!);
    return { kind: 'tool', name: 'InvoiceRead', args: what.includes('*') ? { pattern: what } : { paths: [what] }, text: 'Ich prüfe die Rechnungsdaten.' };
  }
  if ((m = t.match(/^e-rechnungen\s+(\S+)\s+(?:in|nach)\s+(\S+\.xlsx)/i))) return { kind: 'tool', name: 'InvoiceExport', args: { pattern: unq(m[1]!), output_path: unq(m[2]!) }, text: 'Ich schreibe die Rechnungen in eine Tabelle.' };
  if ((m = t.match(/^mache?\s+(\S+\.pdf)\s+durchsuchbar/i))) return { kind: 'tool', name: 'PdfOcr', args: { paths: [unq(m[1]!)] }, text: 'Ich erkenne den Text und lege ihn in eine Kopie.' };
  if ((m = t.match(/^termin\s+(.+?)\s+am\s+(\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2})?)\s+in\s+(\S+\.ics)/i))) return { kind: 'tool', name: 'Calendar', args: { events: [{ title: unq(m[1]!), start: m[2]!, reminders: ['1 Tag'] }], output_path: unq(m[3]!) }, text: 'Ich lege die Kalenderdatei an.' };
  if ((m = t.match(/^stapel\s+(\S+)\s+in\s+(\S+\.xlsx)\s*:\s*([\s\S]+)/i))) return { kind: 'tool', name: 'Batch', args: { pattern: unq(m[1]!), output_path: unq(m[2]!), instruction: m[3]!.trim() }, text: 'Ich gehe die Dateien einzeln durch.' };
  if ((m = t.match(/^entpacke\s+(\S+\.(?:zip|eml|msg))/i))) return { kind: 'tool', name: 'Unpack', args: { paths: [unq(m[1]!)] }, text: 'Ich entpacke die Datei.' };

  // Dokumente: erstelle bericht.docx ...
  if ((m = t.match(new RegExp(`(?:erstelle|schreibe|erzeuge|mach(?:e)?)\\s+(?:(?:ein(?:e|en)?|das|die|den)\\s+)?(?:(?:dokument|bericht|datei)\\s+)?${Q}?([^\\s"“”„'«»]+\\.(docx|xlsx|pptx|pdf))${Q}?(?:\\s+(?:mit|über|zum thema|zu)\\s*:?\\s*([\\s\\S]+)|\\s*:\\s*([\\s\\S]+))?\\s*$`, 'i')))) {
    const body = (m[3] ?? m[4] ?? '').trim();
    return { kind: 'document', path: m[1]!, format: m[2]!.toLowerCase(), markdown: unq(body) };
  }
  // Schreiben: erstelle notiz.txt mit Hallo
  if ((m = t.match(new RegExp(`(?:erstelle|schreibe|lege(?:\\s+an)?|erzeuge)\\s+(?:(?:ein(?:e|en)?|die|das)\\s+)?(?:(?:datei|textdatei|notiz)\\s+)?${Q}?([^\\s"“”„'«»]+\\.[A-Za-z0-9]{1,8})${Q}?\\s+(?:mit(?:\\s+dem\\s+inhalt)?|und schreibe(?:\\s+hinein)?|inhalt)\\s*:?\\s*([\\s\\S]+)$`, 'i')))) {
    return { kind: 'write', path: m[1]!, content: unq(m[2]!) };
  }
  // Excel-Zelle setzen: „setze B2 auf 150 in zahlen.xlsx“
  if ((m = t.match(/setze\s+(?:(?:die\s+)?zelle\s+)?([A-Za-z]{1,3}\d+)\s+auf\s+(.+?)\s+in\s+(\S+\.xlsx)/i))) {
    const v = unq(m[2]!);
    return { kind: 'cell', cell: m[1]!.toUpperCase(), value: /^-?\d+(\.\d+)?$/.test(v) ? Number(v) : v, path: m[3]!.replace(/[.,;]$/, '') };
  }
  // Ersetzen (in Word-Dateien auf Wunsch als Änderungsverfolgung)
  const track = /nachverfolg|änderungsverfolgung|markier/i.test(t);
  if ((m = t.match(new RegExp(`ersetze\\s+${Q}([\\s\\S]+?)${Q}\\s+(?:durch|mit)\\s+${Q}([\\s\\S]*?)${Q}\\s+in\\s+${Q}?([^\\s"“”„'«»]+)${Q}?`, 'i')))) {
    return { kind: 'replace', from: m[1]!, to: m[2]!, path: m[3]!, track };
  }
  if ((m = t.match(/ersetze\s+(\S+)\s+(?:durch|mit)\s+(\S+)\s+in\s+(\S+)/i))) {
    return { kind: 'replace', from: m[1]!, to: m[2]!, path: m[3]!.replace(/[.,;]$/, ''), track };
  }
  // Löschen
  if ((m = t.match(/(?:lösche|loesche|löschen|entferne)\s+(?:(?:die|das|den)\s+)?(?:dateien?\s+)?([\s\S]+)$/i))) {
    const paths = m[1]!
      .split(/\s*(?:,|;|\bund\b)\s*/i)
      .map((p) => unq(p.replace(/[.!]$/, '')))
      .filter(Boolean);
    if (paths.length) return { kind: 'delete', paths };
  }
  // Suche mit Anführungszeichen -> Grep
  if ((m = t.match(new RegExp(`(?:suche|such|grep)\\s+(?:(?:im|in)\\s+(?:dateien|ordner)\\s+)?(?:nach\\s+)?${Q}([\\s\\S]+?)${Q}(?:\\s+in\\s+${Q}?([^\\s"“”„'«»]+)${Q}?)?`, 'i')))) {
    return { kind: 'grep', pattern: m[1]!, path: m[2] };
  }
  // Glob: finde *.pdf
  if ((m = t.match(/(?:finde|suche|zeige|liste)\s+(?:mir\s+)?(?:alle\s+)?(?:dateien\s+)?(?:mit\s+)?(\S*[*?]\S*)/i))) {
    return { kind: 'glob', pattern: unq(m[1]!.replace(/[.,;!]$/, '')) };
  }
  // Auflisten
  if (/\b(liste|zeige|zeig|list|ls)\b[\s\S]*\b(dateien|ordner|verzeichnis|inhalt|ordnerinhalt)\b/i.test(t) || /^ls\b/i.test(t)) {
    const p = t.match(new RegExp(`\\b(?:in|im|von)\\s+(?:dem\\s+)?(?:ordner\\s+)?${Q}?([^\\s"“”„'«»]+?)${Q}?\\s*[.!?]?$`, 'i'));
    const path = p && !/^(ordner|verzeichnis|dateien)$/i.test(p[1]!) ? p[1]! : '.';
    return { kind: 'list', path };
  }
  // Lesen
  if ((m = t.match(new RegExp(`(?:lies|lese|zeige|zeig|öffne|read|was steht in)\\s+(?:mir\\s+)?(?:(?:die|das|den)\\s+)?(?:datei\\s+)?${Q}?([^\\s"“”„'«»]+\\.[A-Za-z0-9]{1,8})${Q}?`, 'i')))) {
    const lim = t.match(/(?:erste[n]?|nur)\s+(\d+)\s+zeilen/i);
    return { kind: 'read', path: m[1]!, limit: lim ? Number(lim[1]) : undefined };
  }
  // Planen
  if ((m = t.match(/^(?:plane|plan|erstelle\s+einen\s+plan(?:\s+für)?|mach\s+einen\s+plan(?:\s+für)?)\b\s*:?\s*([\s\S]*)$/i))) {
    return { kind: 'plan', text: m[1]!.trim() };
  }
  return { kind: 'none' };
}

interface HistoryResult {
  id?: string;
  name: string;
  args: Record<string, unknown>;
  content: string;
}

function parseArgs(c: ToolCall): Record<string, unknown> {
  try {
    const v = JSON.parse(c.function.arguments || '{}');
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

/** Ergebnistext aus einem Werkzeugergebnis; erkennt Fehler. */
function readResult(raw: string): { text: string; error: boolean } {
  let text = raw.trim();
  let error = /^(fehler|error|abgelehnt|nicht erlaubt|⚠|\[fehler|der nutzer hat diese aktion abgelehnt|von einem hook blockiert|unbekanntes werkzeug)/i.test(text);
  try {
    const v = JSON.parse(text);
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      if (v.error || v.ok === false || v.isError === true) {
        error = true;
        text = String(typeof v.error === 'string' ? v.error : (v.message ?? JSON.stringify(v.error ?? v)));
      } else {
        const inner = v.output ?? v.text ?? v.content ?? v.result ?? v.summary ?? v.message;
        text = typeof inner === 'string' ? inner : JSON.stringify(v);
      }
    }
  } catch {
    /* Klartext */
  }
  return { text, error };
}

function lines(t: string): string[] {
  return t.split('\n').map((l) => l.trimEnd()).filter((l) => l.trim());
}

function excerpt(t: string, n = 300): string {
  const s = t.replace(/\s+/g, ' ').trim();
  return s.length > n ? s.slice(0, n) + ' …' : s;
}

function bullets(ls: string[], max: number): string {
  const shown = ls.slice(0, max).map((l) => `- ${l.trim()}`);
  if (ls.length > max) shown.push(`- … und ${ls.length - max} weitere`);
  return shown.join('\n');
}

function describe(r: HistoryResult): string {
  const { text, error } = readResult(r.content);
  if (error) return `Das hat leider nicht geklappt: ${excerpt(text, 240)}`;
  const ls = lines(text);
  const path = typeof r.args.path === 'string' ? r.args.path : '';
  switch (r.name) {
    case 'List':
      return ls.length ? `Hier ist der Ordnerinhalt (${ls.length} Einträge):\n${bullets(ls, 12)}` : 'Der Ordner ist leer.';
    case 'Glob':
      return ls.length ? `Ich habe ${ls.length} passende Dateien gefunden:\n${bullets(ls, 12)}` : 'Es gibt keine passenden Dateien.';
    case 'Grep':
      return ls.length ? `Die Suche hat ${ls.length} Treffer ergeben:\n${bullets(ls, 8)}` : 'Die Suche hat keine Treffer ergeben.';
    case 'Read':
      return `Laut ${path ? `[[${path}]]` : 'der Datei'} (${ls.length} Zeilen) lautet der Anfang:\n\n> ${ls.slice(0, 3).map((l) => l.trim()).join('\n> ') || '(leer)'}`;
    case 'Write':
      return `Fertig, ${path ? `\`${path}\` ist` : 'die Datei ist'} geschrieben.`;
    case 'Edit':
      return `Die Ersetzung in ${path ? `\`${path}\`` : 'der Datei'} ist erledigt.`;
    case 'Delete':
      return `Erledigt: ${Array.isArray(r.args.paths) ? (r.args.paths as string[]).map((p) => `\`${p}\``).join(', ') : 'die Dateien'} wurde(n) entfernt.`;
    case 'Todo':
      return `Die Aufgabenliste steht (${Array.isArray(r.args.todos) ? r.args.todos.length : 0} Punkte).`;
    case 'Ask':
      return `Danke für deine Antwort: ${excerpt(text, 200)}`;
    case 'Python':
      return `Der Python-Code wurde ausgeführt. Ausgabe:\n\n${'```'}\n${text.slice(0, 800) || '(keine Ausgabe)'}\n${'```'}`;
    case 'Shell':
      return `Der Befehl wurde ausgeführt. Ausgabe:\n\n${'```'}\n${text.slice(0, 800) || '(keine Ausgabe)'}\n${'```'}`;
    case 'WebSearch':
      return `Das Ergebnis der Websuche:\n${bullets(ls, 6) || 'keine Treffer'}`;
    case 'CreateDocument':
      return `Das Dokument ${path ? `\`${path}\`` : ''} wurde erstellt.`;
    case 'ExitPlanMode':
      return `Ich habe den Plan vorgelegt. Rückmeldung: ${excerpt(text, 200) || 'keine'}`;
    case 'GenerateImage':
      return `Das Bild ist fertig${path ? ` und liegt als \`${path}\` im Ordner` : ''}.`;
    case 'ToolSearch':
      return `Die Werkzeugsuche liefert:\n${bullets(ls, 6) || 'keine Treffer'}`;
    case 'Task':
      return `Der Unteragent meldet: ${excerpt(text, 400)}`;
    default:
      return `Ergebnis von ${r.name}: ${excerpt(text, 300)}`;
  }
}

function genericPlan(text: string): string {
  const aufgabe = text || 'die gestellte Aufgabe';
  return `## Plan\n\n**Ziel:** ${aufgabe}\n\n1. Relevante Dateien im Ordner sichten\n2. Änderungen vorbereiten und vorab zeigen\n3. Nach deiner Freigabe umsetzen\n4. Ergebnis prüfen und zusammenfassen`;
}

function todosFrom(text: string): { content: string; status: string }[] {
  const body = text.replace(/^für\s+/i, '').replace(/^[^:]{1,40}:\s*/, (m) => (m.includes(',') ? m : ''));
  let items = body.split(/\s*(?:,|;|\bund dann\b|\bdann\b|\bund\b)\s*/i).map((s) => s.trim().replace(/[.!]$/, '')).filter(Boolean);
  if (items.length < 2) {
    const a = text.trim() || 'Aufgabe';
    items = ['Anforderungen klären', `${a} umsetzen`, 'Ergebnis prüfen'];
  }
  return items.slice(0, 8).map((content, i) => ({ content: content.charAt(0).toUpperCase() + content.slice(1), status: i === 0 ? 'in_progress' : 'pending' }));
}

function askFrom(rest: string): Record<string, unknown> {
  const clean = rest.replace(/[?.!]+$/, '').trim();
  let options: { label: string; description: string }[] = [];
  const om = clean.match(/([\p{L}\d][\p{L}\d-]*(?:\s*,\s*[\p{L}\d][\p{L}\d-]*)*)\s+oder\s+([\p{L}\d][\p{L}\d-]*)/u);
  if (om) {
    options = [...om[1]!.split(/\s*,\s*/), om[2]!].map((l) => ({ label: l.charAt(0).toUpperCase() + l.slice(1), description: `Auswahl: ${l}` }));
  } else {
    options = [
      { label: 'Ja', description: 'Zustimmen' },
      { label: 'Nein', description: 'Ablehnen' },
      { label: 'Später', description: 'Noch nicht entscheiden' },
    ];
  }
  const topic = clean.replace(/^(?:nach|ob|was|welche[nrs]?|wie)\s+(?:ich|wir)?\s*/i, '').trim();
  const question = om ? `Was davon ${/ich/i.test(clean) ? 'möchtest du' : 'passt'}: ${options.map((o) => o.label).join(' oder ')}?` : `${topic ? topic.charAt(0).toUpperCase() + topic.slice(1) : 'Wie möchtest du fortfahren'}?`;
  return {
    questions: [{ question, header: 'Auswahl', options, multiSelect: /mehrere|mehrfach/i.test(rest) }],
  };
}

function thinkFor(intent: Intent, tool: string | undefined): string {
  if (tool) return `Der Nutzer möchte etwas, das ich mit dem Werkzeug ${tool} erledigen kann. Ich rufe es mit den passenden Parametern auf.`;
  return 'Die Nachricht passt zu keinem meiner festen Muster. Ich erkläre kurz, was ich kann.';
}

/** Kernlogik: entscheidet anhand des Verlaufs seit der letzten Nutzernachricht, was als Nächstes kommt. */
export function planReply(messages: ChatMessage[], toolNames: Set<string>, opts: { thinking?: boolean } = {}): Reply {
  const has = (n: string) => toolNames.has(n);
  let lastUser = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i]!.role === 'user') {
      lastUser = i;
      break;
    }
  }
  const userText = cleanUserText(textOf(messages[lastUser]?.content));
  const history = messages.slice(lastUser + 1);

  const callIndex = new Map<string, ToolCall>();
  for (const m of history) for (const c of m.tool_calls ?? []) callIndex.set(c.id, c);
  const results: HistoryResult[] = history
    .filter((m) => m.role === 'tool')
    .map((m) => {
      const call = m.tool_call_id ? callIndex.get(m.tool_call_id) : undefined;
      return { id: m.tool_call_id, name: call?.function.name ?? m.name ?? 'Werkzeug', args: call ? parseArgs(call) : {}, content: textOf(m.content) };
    });
  const calledNames = [...callIndex.values()].map((c) => c.function.name);

  const withThink = (r: Reply, tool?: string, intent: Intent = { kind: 'none' }): Reply => (opts.thinking ? { think: thinkFor(intent, tool), ...r } : r);

  // Nach Werkzeugergebnissen
  if (results.length) {
    const intent = detectIntent(userText);
    const last = results[results.length - 1]!;
    const lastFailed = readResult(last.content).error;
    const office = (intent.kind === 'replace' || intent.kind === 'cell') && /\.(docx|xlsx|pptx)$/i.test(intent.path);
    const editName = office ? 'OfficeEdit' : 'Edit';
    if (intent.kind === 'replace' && !calledNames.includes(editName) && calledNames.includes('Read') && has(editName) && !lastFailed) {
      const args = office
        ? { path: intent.path, replacements: [{ find: intent.from, replace: intent.to }], ...(intent.track ? { track_changes: true } : {}) }
        : { path: intent.path, old_string: intent.from, new_string: intent.to };
      return withThink({ text: `Ich ersetze „${intent.from}“ durch „${intent.to}“ in \`${intent.path}\`.`, calls: [{ name: editName, args }] }, editName, intent);
    }
    if (intent.kind === 'cell' && !calledNames.includes('OfficeEdit') && calledNames.includes('Read') && has('OfficeEdit') && !lastFailed) {
      return withThink(
        { text: `Ich setze ${intent.cell} auf ${intent.value}.`, calls: [{ name: 'OfficeEdit', args: { path: intent.path, cells: [{ cell: intent.cell, value: intent.value }] } }] },
        'OfficeEdit',
        intent,
      );
    }
    // Nur die Ergebnisse des letzten Schritts zusammenfassen
    const lastAssistant = [...history].reverse().find((m) => m.role === 'assistant' && m.tool_calls?.length);
    const ids = new Set((lastAssistant?.tool_calls ?? []).map((c) => c.id));
    const lastStep = results.filter((r) => !ids.size || (r.id !== undefined && ids.has(r.id)));
    const parts = (lastStep.length ? lastStep : [last]).map(describe);
    if ((intent.kind === 'replace' || intent.kind === 'cell') && calledNames.includes(editName) && !lastFailed) {
      return withThink({ text: `Fertig. ${parts.join('\n\n')}` });
    }
    return withThink({ text: parts.join('\n\n') });
  }

  // Auftrag der Stapelverarbeitung an einen Unteragenten: gleich mit den gewünschten Feldern antworten
  const item = /^Bearbeite genau eine Datei: (.+)[\s\S]*besteht: (\{.*\})/.exec(userText);
  if (item) return { text: JSON.stringify(Object.fromEntries(Object.keys(JSON.parse(item[2]!) as object).map((k) => [k, `Testmodell: ${item[1]}`]))) };

  // Planmodus: nur Lesewerkzeuge plus ExitPlanMode
  // Python/Shell laufen im Planmodus schreibgeschützt und zählen nicht als ändernd
  const mutating = ['Write', 'Edit', 'Delete', 'CreateDocument', 'OfficeEdit', 'PdfPages', 'MailMerge', 'Unpack', 'PdfOcr', 'PdfExport', 'InvoiceExport', 'Calendar', 'Batch'].some(has);
  if (has('ExitPlanMode') && !mutating) {
    return withThink(
      { text: 'Ich habe mir die Aufgabe angesehen und lege dir einen Plan vor.', calls: [{ name: 'ExitPlanMode', args: { plan: genericPlan(userText) } }] },
      'ExitPlanMode',
    );
  }

  const intent = detectIntent(userText);
  const unavailable = (n: string): Reply => ({ text: `Dafür bräuchte ich das Werkzeug **${n}**, das in dieser Sitzung nicht zur Verfügung steht.` });
  const call = (name: string, args: Record<string, unknown>, text?: string): Reply => withThink({ text, calls: [{ name, args }] }, name, intent);

  switch (intent.kind) {
    case 'python':
      return has('Python') ? call('Python', { code: intent.code, description: 'Python-Code ausführen', ...(intent.background ? { run_in_background: true } : {}) }, intent.background ? 'Ich starte den Python-Code im Hintergrund.' : 'Ich führe den Python-Code aus.') : unavailable('Python');
    case 'shell':
      return has('Shell') ? call('Shell', { command: intent.command, description: 'Befehl ausführen', ...(intent.background ? { run_in_background: true } : {}) }, intent.background ? 'Ich starte den Befehl im Hintergrund.' : 'Ich führe den Befehl aus.') : unavailable('Shell');
    case 'websearch':
      return has('WebSearch') ? call('WebSearch', { query: intent.query }, `Ich suche im Web nach „${intent.query}“.`) : unavailable('WebSearch');
    case 'task':
      return has('Task') ? call('Task', { description: intent.prompt.slice(0, 50), prompt: intent.prompt, ...(intent.agent ? { agent: intent.agent } : {}) }, intent.agent ? `Ich übergebe das an den Agenten ${intent.agent}.` : 'Ich übergebe das an einen Unteragenten.') : unavailable('Task');
    case 'image':
      return has('GenerateImage') ? call('GenerateImage', { prompt: intent.prompt, path: 'bild.png' }, `Ich erzeuge ein Bild: ${intent.prompt}.`) : unavailable('GenerateImage');
    case 'toolsearch':
      return has('ToolSearch') ? call('ToolSearch', { query: intent.query }, `Ich suche passende Werkzeuge für „${intent.query}“.`) : unavailable('ToolSearch');
    case 'ask':
      return has('Ask') ? call('Ask', askFrom(intent.rest), 'Ich habe dazu eine Rückfrage.') : unavailable('Ask');
    case 'document':
      return has('CreateDocument')
        ? call(
            'CreateDocument',
            { path: intent.path, format: intent.format, markdown: intent.markdown ? `# ${intent.path.replace(/\.\w+$/, '')}\n\n${intent.markdown}` : `# ${intent.path.replace(/\.\w+$/, '')}\n\nDieses Dokument wurde vom Testmodell erzeugt.` },
            `Ich erstelle \`${intent.path}\`.`,
          )
        : unavailable('CreateDocument');
    case 'write':
      return has('Write') ? call('Write', { path: intent.path, content: intent.content }, `Ich lege \`${intent.path}\` an.`) : unavailable('Write');
    case 'cell':
      return has('Read') ? call('Read', { path: intent.path }, `Zuerst lese ich \`${intent.path}\`.`) : unavailable('OfficeEdit');
    case 'replace':
      return has('Read') ? call('Read', { path: intent.path }, `Zuerst lese ich \`${intent.path}\`.`) : has('Edit') ? call('Edit', { path: intent.path, old_string: intent.from, new_string: intent.to }) : unavailable('Edit');
    case 'delete':
      return has('Delete') ? call('Delete', { paths: intent.paths }, 'Ich verschiebe das in den Papierkorb.') : unavailable('Delete');
    case 'grep':
      return has('Grep') ? call('Grep', { pattern: intent.pattern, ...(intent.path ? { path: intent.path } : {}), output_mode: 'content' }, `Ich suche nach „${intent.pattern}“.`) : unavailable('Grep');
    case 'glob': {
      const pattern = intent.pattern.includes('/') || intent.pattern.startsWith('**') ? intent.pattern : `**/${intent.pattern}`;
      return has('Glob') ? call('Glob', { pattern }, `Ich suche Dateien mit dem Muster \`${pattern}\`.`) : unavailable('Glob');
    }
    case 'list':
      return has('List') ? call('List', { path: intent.path }, 'Ich liste den Ordnerinhalt auf.') : unavailable('List');
    case 'read':
      return has('Read') ? call('Read', { path: intent.path, ...(intent.limit ? { limit: intent.limit } : {}) }, `Ich lese \`${intent.path}\`.`) : unavailable('Read');
    case 'tool':
      return has(intent.name) ? call(intent.name, intent.args, intent.text) : unavailable(intent.name);
    case 'plan':
      return has('Todo') ? call('Todo', { todos: todosFrom(intent.text) }, 'Ich lege eine Aufgabenliste an.') : { text: genericPlan(intent.text) };
    default: {
      const greeting = /^(hallo|hi|hey|guten\s+(tag|morgen|abend)|moin)\b/i.test(userText) ? 'Hallo! ' : '';
      return withThink({ text: `${greeting}${TEST_MODEL_HELP}` });
    }
  }
}

// ---------------------------------------------------------------------------
// Ausgabe im OpenAI-Format

export interface RenderOptions {
  model: string;
  promptChars: number;
  chunkDelayMs: number;
  signal?: AbortSignal;
}

function estTokens(chars: number): number {
  return Math.max(1, Math.ceil(chars / 3.5));
}

function fullContent(reply: Reply): string {
  return `${reply.think ? `<think>\n${reply.think}\n</think>\n\n` : ''}${reply.text ?? ''}`;
}

function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  if (ms <= 0) return Promise.resolve();
  return new Promise((resolve) => {
    const t = setTimeout(resolve, ms);
    signal?.addEventListener('abort', () => {
      clearTimeout(t);
      resolve();
    }, { once: true });
  });
}

function pieces(text: string): string[] {
  return text.match(/\S+\s*|\s+/g) ?? [];
}

let idCounter = 0;
function newId(prefix: string): string {
  idCounter = (idCounter + 1) % 1_000_000;
  return `${prefix}${Date.now().toString(36)}${idCounter.toString(36)}`;
}

/** Liefert die Chunks einer Streaming-Antwort (ohne SSE-Rahmen). */
export async function* streamChunks(reply: Reply, o: RenderOptions): AsyncGenerator<Record<string, unknown>> {
  const id = newId('chatcmpl-test-');
  const created = Math.floor(Date.now() / 1000);
  const base = { id, object: 'chat.completion.chunk', created, model: o.model };
  const calls = reply.calls ?? [];
  yield { ...base, choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] };
  let completionChars = 0;

  for (const piece of pieces(fullContent(reply))) {
    if (o.signal?.aborted) return;
    completionChars += piece.length;
    yield { ...base, choices: [{ index: 0, delta: { content: piece }, finish_reason: null }] };
    await sleep(o.chunkDelayMs, o.signal);
  }

  calls.forEach((c) => {
    completionChars += c.name.length;
  });
  for (let i = 0; i < calls.length; i++) {
    const c = calls[i]!;
    const args = JSON.stringify(c.args);
    completionChars += args.length;
    yield {
      ...base,
      choices: [{ index: 0, delta: { tool_calls: [{ index: i, id: newId('call_'), type: 'function', function: { name: c.name, arguments: '' } }] }, finish_reason: null }],
    };
    for (let p = 0; p < args.length; p += 24) {
      if (o.signal?.aborted) return;
      yield { ...base, choices: [{ index: 0, delta: { tool_calls: [{ index: i, function: { arguments: args.slice(p, p + 24) } }] }, finish_reason: null }] };
      await sleep(Math.min(o.chunkDelayMs, 10), o.signal);
    }
  }
  yield { ...base, choices: [{ index: 0, delta: {}, finish_reason: calls.length ? 'tool_calls' : 'stop' }] };
  const prompt = estTokens(o.promptChars);
  const completion = estTokens(completionChars);
  yield { ...base, choices: [], usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion } };
}

/** Nicht-Streaming-Antwort (chat.completion). */
export function renderJson(reply: Reply, o: RenderOptions): Record<string, unknown> {
  const calls = reply.calls ?? [];
  const content = fullContent(reply);
  const toolCalls = calls.map((c) => ({ id: newId('call_'), type: 'function', function: { name: c.name, arguments: JSON.stringify(c.args) } }));
  const completionChars = content.length + toolCalls.reduce((n, c) => n + c.function.name.length + c.function.arguments.length, 0);
  const prompt = estTokens(o.promptChars);
  const completion = estTokens(completionChars);
  return {
    id: newId('chatcmpl-test-'),
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model: o.model,
    choices: [
      {
        index: 0,
        message: { role: 'assistant', content: content || null, ...(toolCalls.length ? { tool_calls: toolCalls } : {}) },
        finish_reason: calls.length ? 'tool_calls' : 'stop',
      },
    ],
    usage: { prompt_tokens: prompt, completion_tokens: completion, total_tokens: prompt + completion },
  };
}

/** Kurzform: Request-Body (OpenAI) → Antwortplan. */
export function replyForRequest(body: { messages?: ChatMessage[]; tools?: { function?: { name?: string } }[]; chat_template_kwargs?: { enable_thinking?: boolean } }): Reply {
  const names = new Set((body.tools ?? []).map((t) => t.function?.name).filter((n): n is string => !!n));
  return planReply(body.messages ?? [], names, { thinking: body.chat_template_kwargs?.enable_thinking === true });
}
