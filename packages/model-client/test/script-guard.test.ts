import { describe, expect, it } from 'vitest';
import { ScriptGuard } from '../src/script-guard.js';
import type { ChatMessage, ChatRequest, ModelClient } from '../src/types.js';

/** Erste Anfrage = Antwort in Stücken, jede weitere = Nachfrage zu einer Stelle */
function setup(answer: string, fix: Record<string, string>, opts: { size?: number; tools?: Record<string, unknown>; satz?: string } = {}) {
  const asked: string[] = [];
  const saetze: string[] = [];
  const inner: ModelClient = {
    async chat(req, onEvent) {
      const run = /⟦([^⟧]*)⟧(?![^⟦]*⟦)/.exec(String(req.messages.at(-1)!.content))?.[1];
      const satz = /geraten:\n\n(.*)\n\nSchreib/s.exec(String(req.messages.at(-1)!.content))?.[1];
      if (satz !== undefined) {
        saetze.push(satz);
        return { message: { role: 'assistant', content: opts.satz ?? '还是中文' }, finishReason: 'stop' };
      }
      if (run !== undefined) {
        asked.push(run);
        await new Promise((r) => setTimeout(r, 2));
        return { message: { role: 'assistant', content: fix[run] ?? '还是中文' }, finishReason: 'stop' };
      }
      for (let i = 0; i < answer.length; i += opts.size ?? 3) onEvent?.({ type: 'text', delta: answer.slice(i, i + (opts.size ?? 3)) });
      const message: ChatMessage = { role: 'assistant', content: answer };
      if (opts.tools) message.tool_calls = [{ id: '1', type: 'function', function: { name: 'Write', arguments: JSON.stringify(opts.tools) } }];
      return { message, finishReason: 'stop' };
    },
  };
  const run = async (messages: ChatRequest['messages']) => {
    const deltas: string[] = [];
    const res = await new ScriptGuard(inner).chat({ messages }, (e) => e.type === 'text' && deltas.push(e.delta));
    return { streamed: deltas.join(''), deltas, message: res.message };
  };
  return { asked, saetze, run };
}
const frage: ChatMessage[] = [{ role: 'user', content: 'Wann endet der Vertrag?' }];

describe('ScriptGuard', () => {
  it('ersetzt chinesische Stellen im Strom und in der fertigen Nachricht, unabhängig von der Stückelung', async () => {
    const text = 'Der Vertrag endet im 十二月 2026. Danach gilt eine Frist von三个月，also bis März.\n\nMehr dazu in § 2.';
    for (const size of [1, 4, 500]) {
      const s = setup(text, { '十二月': 'Dezember', '三个月，': 'drei Monaten,' }, { size });
      const r = await s.run(frage);
      expect(r.streamed).toBe('Der Vertrag endet im Dezember 2026. Danach gilt eine Frist von drei Monaten, also bis März.\n\nMehr dazu in § 2.');
      expect(r.message.content).toBe(r.streamed);
      expect(s.asked).toEqual(['十二月', '三个月，']);
    }
  });
  it('gibt den Text davor sofort weiter und fragt ohne Fund gar nicht nach', async () => {
    const s = setup('Alles auf Deutsch, auch „Zitate“ und 5 €.', {});
    const r = await s.run(frage);
    expect(r.streamed).toBe('Alles auf Deutsch, auch „Zitate“ und 5 €.');
    expect(s.asked).toEqual([]);
    const t = await setup('Guten Tag. Das ist 好.', { 好: 'gut' }).run(frage);
    expect(t.deltas[0]).toBe('Gut');
    expect(t.streamed).toBe('Guten Tag. Das ist gut.');
  });
  it('lässt doppelte Angaben samt Klammern weg und ersetzt reine Satzzeichen ohne Modell', async () => {
    const s = setup('Der Vertrag (合同) gilt。Preis：5 €，netto', { 合同: 'Vertrag' });
    expect((await s.run(frage)).streamed).toBe('Der Vertrag gilt. Preis: 5 €, netto');
    expect(s.asked).toEqual(['合同']);
  });
  it('übernimmt aus dem neu geschriebenen Satz nur die fremden Stellen', async () => {
    const text = 'Kurz vorab. Ich 建议, die Klausel zu 删除.';
    const gut = setup(text, {}, { satz: 'Ich empfehle, die Klausel zu streichen.' });
    expect((await gut.run(frage)).streamed).toBe('Kurz vorab. Ich empfehle, die Klausel zu streichen.');
    expect(gut.saetze).toEqual(['Ich 建议, die Klausel zu 删除.']);
    expect(gut.asked).toEqual([]);
    // Sonst etwas verändert (Klausel → Absatz): Satz verwerfen, Stelle für Stelle fragen
    const frei = setup(text, { 建议: 'rate', 删除: 'streichen' }, { satz: 'Ich empfehle, den Absatz zu streichen.' });
    expect((await frei.run(frage)).streamed).toBe('Kurz vorab. Ich rate, die Klausel zu streichen.');
  });
  it('lässt die Stelle weg, wenn auch der zweite Versuch nicht deutsch ist', async () => {
    const s = setup('Das ist 非常 wichtig.', {});
    expect((await s.run(frage)).streamed).toBe('Das ist wichtig.');
    expect(s.asked).toHaveLength(2);
  });
  it('säubert Werkzeugaufrufe, bevor etwas in eine Datei gelangt', async () => {
    const r = await setup('', { 价格: 'Preis' }, { tools: { path: 'a.docx', rows: [['Artikel', '价格'], [1, null]] } }).run(frage);
    expect(JSON.parse(r.message.tool_calls![0]!.function.arguments)).toEqual({ path: 'a.docx', rows: [['Artikel', 'Preis'], [1, null]] });
  });
  it('lässt Zitate aus Dateien und gewollt fremdsprachige Gespräche in Ruhe', async () => {
    const text = 'Der Hersteller heißt 华为技术.';
    const zitat = setup(text, {});
    expect((await zitat.run([...frage, { role: 'tool', content: 'Lieferant: 华为技术 GmbH', tool_call_id: '1' }])).streamed).toBe(text);
    for (const q of ['Übersetze das ins Chinesische', '请用中文回答']) expect((await setup(text, {}).run([{ role: 'user', content: q }])).streamed).toBe(text);
    expect(zitat.asked).toEqual([]);
    expect((await setup('Gut 好的.', { 好的: 'in Ordnung' }).run([{ role: 'user', content: 'Bitte keine chinesischen Zeichen' }])).streamed).toBe('Gut in Ordnung.');
  });
});
