import { newToolCallId, type ChatMessage, type ChatRequest, type ChatResponse, type ModelClient, type StreamEvent, type ToolCall } from '@bh/model-client';
import type { HostKind } from '../office/host.js';

function textOf(m: ChatMessage | undefined): string {
  if (!m) return '';
  return typeof m.content === 'string' ? m.content : Array.isArray(m.content) ? m.content.map((p) => (p.type === 'text' ? p.text : '')).join(' ') : '';
}

function call(name: string, args: Record<string, unknown>): ToolCall {
  return { id: newToolCallId(), type: 'function', function: { name, arguments: JSON.stringify(args) } };
}

/**
 * Kleines Drehbuch statt eines Sprachmodells: damit lässt sich das Add-in im Browser
 * ausprobieren, auch ohne Gateway. Antwortet auf Schnellaktionen mit passenden
 * Werkzeugaufrufen, sonst mit einem Hinweis.
 */
export class DemoModel implements ModelClient {
  constructor(private kind: HostKind) {}

  async chat(req: ChatRequest, onEvent?: (e: StreamEvent) => void): Promise<ChatResponse> {
    const msgs = req.messages;
    let lastUser = -1;
    for (let i = msgs.length - 1; i >= 0; i--) if (msgs[i]!.role === 'user') { lastUser = i; break; }
    const ask = textOf(msgs[lastUser]).toLowerCase();
    const results = msgs.slice(lastUser + 1).filter((m) => m.role === 'tool');
    const calls = msgs.slice(lastUser + 1).filter((m) => m.role === 'assistant' && m.tool_calls?.length).flatMap((m) => m.tool_calls!.map((c) => c.function.name));

    let message: ChatMessage;
    const say = (text: string): ChatMessage => ({ role: 'assistant', content: text });
    const use = (text: string, ...tc: ToolCall[]): ChatMessage => ({ role: 'assistant', content: text || null, tool_calls: tc });

    const k = this.kind;
    if (!results.length) {
      if (k === 'word') message = use('', call('WordRead', {}));
      else if (k === 'excel') message = use('', call('ExcelRead', {}));
      else if (k === 'powerpoint') message = use('', call('PptRead', {}));
      else message = use('', call('MailRead', {}));
    } else if (k === 'word' && /formell/.test(ask) && !calls.includes('WordReplace')) {
      message = use('Ich ersetze zwei Formulierungen durch formellere.', call('WordReplace', { find: 'vielen Dank für Ihre Anfrage', replacement: 'wir danken Ihnen für Ihre Anfrage' }));
    } else if (k === 'word' && /korrektur/.test(ask) && !calls.includes('WordComment')) {
      message = use('Eine Stelle kommentiere ich, statt sie zu ändern.', call('WordComment', { find: 'Zahlungsziel sind 14 Tage', comment: 'Bitte prüfen: Passt das Zahlungsziel zu den Rahmenkonditionen?' }));
    } else if (k === 'excel' && /diagramm/.test(ask) && !calls.includes('ExcelChart')) {
      message = use('Ich erstelle ein Säulendiagramm aus den Monatswerten.', call('ExcelChart', { range: 'A1:C4', type: 'column', title: 'Umsatz je Region' }));
    } else if (k === 'excel' && /formel/.test(ask) && !calls.includes('ExcelWrite')) {
      message = use('Ich trage die Summe der Monatswerte darunter ein.', call('ExcelWrite', { range: 'B5', values: [['=SUM(B2:B4)', '=SUM(C2:C4)', '=SUM(D2:D4)']] }));
    } else if (k === 'outlook' && /antwort/.test(ask) && !calls.includes('MailDraftReply')) {
      message = use('', call('MailDraftReply', { body: 'Guten Tag Frau Winter,\n\nvielen Dank für Ihre Nachricht. Wir verschieben die Lieferung gern in die erste Dezemberwoche und bestätigen Ihnen den genauen Termin bis Freitag.\n\nFreundliche Grüße\nJonas Berger' }));
    } else {
      const tail = '\n\n*Hinweis: Das ist die Offline-Demo ohne Sprachmodell. Sobald du dich beim Gateway anmeldest, antwortet das Firmenmodell.*';
      const body =
        k === 'word'
          ? 'Das Angebot an Frau Winter umfasst 20 Schreibtische, 20 Bürostühle und 4 Besprechungstische für das neue Büro in Köln. Gesamtpreis **18.450 Euro netto**, Lieferung innerhalb von 6 Wochen, Zahlungsziel 14 Tage.'
          : k === 'excel'
            ? 'Das Blatt **Umsatz** zeigt Monatswerte für Region Nord und Süd; die Spalte „Gesamt“ summiert beide. Der März ist mit 27.650 der stärkste Monat.'
            : k === 'powerpoint'
              ? 'Die Präsentation hat zwei Folien: **Quartalsbericht** (Umsatz +8 %, neue Region Nord) und **Ausblick** (drei neue Stellen, Umzug im Frühjahr).'
              : 'Marta Winter bittet darum, die Lieferung aus KW 48 in die erste Dezemberwoche zu verschieben, weil das Gebäude bis zum 30. November gesperrt ist. Sie erwartet eine kurze Rückmeldung.';
      message = say(results.some((r) => /abgelehnt/.test(textOf(r))) ? 'Alles klar, ich habe nichts geändert.' : `${calls.length > 1 ? 'Erledigt. ' : ''}${body}${tail}`);
    }
    if (typeof message.content === 'string' && message.content) {
      for (const part of message.content.match(/.{1,24}/gs) ?? []) onEvent?.({ type: 'text', delta: part });
    }
    return {
      message,
      finishReason: message.tool_calls?.length ? 'tool_calls' : 'stop',
      usage: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 },
    };
  }
}
