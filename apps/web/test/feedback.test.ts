import type { ChatMessage } from '@bh/model-client';
import { describe, expect, it } from 'vitest';
import type { SessionView } from '../src/state/conversation';
import {
  ANSWER_MAX,
  buildFeedbackBody,
  evalDraft,
  feedbackCaseFor,
  feedbackStorageKey,
  QUESTION_MAX,
  readRating,
  REASONS,
  writeRating,
} from '../src/state/features/feedback';
import { ATTACHMENT_ONLY_TEXT } from '../src/state/features/attachment-format';

function session(messages: ChatMessage[], extra: Partial<SessionView> = {}): SessionView {
  return {
    id: 's1',
    title: 't',
    mode: 'default' as SessionView['mode'],
    todos: [],
    usage: { prompt_tokens: 0, completion_tokens: 0, total_tokens: 0 } as unknown as SessionView['usage'],
    turns: [{ turn: 0, index: 0, text: 'x', time: 0 }],
    contextTokens: 0,
    contextWindow: 0,
    modelId: 'testmodell',
    messages,
    tools: {},
    folders: [],
    ...extra,
  };
}

const typed = 'Fasse die Datei zusammen.';
const content = `${typed}\n\n<anhang name="vertrag.txt">\nGeheimer Vertragstext\n</anhang>`;
const messages: ChatMessage[] = [
  { role: 'user', content, display: typed },
  {
    role: 'assistant',
    content: '',
    tool_calls: [
      { id: 'c1', type: 'function', function: { name: 'Read', arguments: '{"path":"Personal/geheim.txt"}' } },
      { id: 'c2', type: 'function', function: { name: 'Read', arguments: '{"path":"b.txt"}' } },
    ],
  },
  { role: 'tool', tool_call_id: 'c1', content: 'Dateiinhalt' },
  { role: 'tool', tool_call_id: 'c2', content: 'Dateiinhalt' },
  { role: 'assistant', content: '', tool_calls: [{ id: 'c3', type: 'function', function: { name: 'Python', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'c3', content: 'ok' },
  { role: 'assistant', content: 'Die Datei regelt die Kündigung.' },
] as ChatMessage[];
const item = { kind: 'assistant' as const, key: 'm:6', index: 6, text: 'Die Datei regelt die Kündigung.', turn: 0, lastOfTurn: true };

describe('Rückmeldung: Nutzlast', () => {
  it('enthält ohne Häkchen keinen Text', () => {
    const s = session(messages);
    const body = buildFeedbackBody({ rating: 'down', reason: 'falsch', model: s.modelId, withCase: false, caseData: feedbackCaseFor(s, item) });
    expect(body).toEqual({ rating: 'down', reason: 'falsch', model: 'testmodell' });
    const json = JSON.stringify(body);
    expect(json).not.toContain('Fasse');
    expect(json).not.toContain('Kündigung');
    expect(json).not.toContain('s1');
  });

  it('Daumen hoch ohne Grund', () => {
    expect(buildFeedbackBody({ rating: 'up', model: 'm', withCase: false })).toEqual({ rating: 'up', model: 'm' });
  });

  it('mit Häkchen: Frage wie getippt, Antwort und Werkzeugnamen, ohne Anhänge oder Eingaben', () => {
    const s = session(messages);
    const c = feedbackCaseFor(s, item);
    expect(c).toEqual({ question: typed, answer: 'Die Datei regelt die Kündigung.', tools: ['Read', 'Python'] });
    const json = JSON.stringify(buildFeedbackBody({ rating: 'down', model: 'testmodell', withCase: true, caseData: c }));
    expect(json).not.toContain('Geheimer Vertragstext');
    expect(json).not.toContain('Personal/geheim.txt');
    expect(json).not.toContain('Dateiinhalt');
  });

  it('entfernt Anhangblöcke auch ohne display', () => {
    const s = session([{ role: 'user', content }, { role: 'assistant', content: 'Antwort' }] as ChatMessage[]);
    const c = feedbackCaseFor(s, { ...item, index: 1, text: 'Antwort' });
    expect(c?.question).toBe(typed);
    expect(c?.tools).toEqual([]);
  });

  it('nimmt Werkzeugnamen aus session.tools, wenn vorhanden', () => {
    const s = session(messages, { tools: { c3: { id: 'c3', call: { id: 'c3', name: 'CreateDocument', label: 'x', title: '', input: { secret: 1 }, kind: 'write' } } } as any });
    expect(feedbackCaseFor(s, item)?.tools).toEqual(['Read', 'CreateDocument']);
  });

  it('kürzt auf die Grenzen', () => {
    const s = session([{ role: 'user', content: 'q'.repeat(QUESTION_MAX + 50) }, { role: 'assistant', content: 'a' }] as ChatMessage[]);
    const c = feedbackCaseFor(s, { ...item, index: 1, text: 'a'.repeat(ANSWER_MAX + 50) })!;
    expect(c.question.length).toBe(QUESTION_MAX);
    expect(c.answer.length).toBe(ANSWER_MAX);
  });

  it('kein Fall bei leerer Frage oder leerer Antwort', () => {
    const onlyAttachment = session([{ role: 'user', content: '<anhang name="a.txt">\nx\n</anhang>', display: '' }, { role: 'assistant', content: 'Antwort' }] as ChatMessage[]);
    expect(feedbackCaseFor(onlyAttachment, { ...item, index: 1, text: 'Antwort' })).toBeNull();
    expect(feedbackCaseFor(session(messages), { ...item, text: '   ' })).toBeNull();
  });

  it('ein nachgereichter Fall wird nie als bloße Zählung gesendet', () => {
    expect(() => buildFeedbackBody({ rating: 'up', model: 'm', withCase: true, caseData: { question: ' ', answer: 'a', tools: [] }, followUp: true })).toThrow();
    expect(() => buildFeedbackBody({ rating: 'up', model: 'm', withCase: true, caseData: null, followUp: true })).toThrow();
    expect(() => buildFeedbackBody({ rating: 'up', model: 'm', withCase: false, followUp: true })).toThrow();
    const ok = buildFeedbackBody({ rating: 'up', model: 'm', withCase: true, caseData: { question: 'q', answer: 'a', tools: [] }, followUp: true });
    expect(ok).toMatchObject({ followUp: true, case: { question: 'q', answer: 'a' } });
  });

  it('kein Fall bei importierter Frage oder bloßem „Siehe Anhang.“', () => {
    const imported = session([{ role: 'user', content: 'Frage aus einer anderen Sitzung', imported: true } as ChatMessage, { role: 'assistant', content: 'Antwort' }] as ChatMessage[]);
    expect(feedbackCaseFor(imported, { ...item, index: 1, text: 'Antwort' })).toBeNull();
    expect(ATTACHMENT_ONLY_TEXT).toBe('Siehe Anhang.');
    const onlyFile = session([{ role: 'user', content: `${ATTACHMENT_ONLY_TEXT}\n\n<anhang name="a.txt">\nx\n</anhang>`, display: ATTACHMENT_ONLY_TEXT }, { role: 'assistant', content: 'Antwort' }] as ChatMessage[]);
    expect(feedbackCaseFor(onlyFile, { ...item, index: 1, text: 'Antwort' })).toBeNull();
  });

  it('lässt Werkzeugnamen weg, die das Gateway ablehnen würde', () => {
    const s = session([
      { role: 'user', content: 'Frage' },
      { role: 'assistant', content: '', tool_calls: [
        { id: 'a', type: 'function', function: { name: 'mcp__wiki__suche', arguments: '{}' } },
        { id: 'b', type: 'function', function: { name: 'Werkzeug mit Leerzeichen', arguments: '{}' } },
        { id: 'c', type: 'function', function: { name: 'x'.repeat(101), arguments: '{}' } },
      ] },
      { role: 'assistant', content: 'Antwort' },
    ] as ChatMessage[]);
    expect(feedbackCaseFor(s, { ...item, index: 2, text: 'Antwort' })?.tools).toEqual(['mcp__wiki__suche']);
  });

  it('ohne Zug kein Fall', () => {
    const s = session(messages, { turns: [] });
    expect(feedbackCaseFor(s, { ...item, turn: undefined })).toBeNull();
  });

  it('hat die sechs Gründe in der Reihenfolge des Entwurfs', () => {
    expect(REASONS.map((r) => r.label)).toEqual(['Falsch', 'Unvollständig', 'Aufgabe nicht verstanden', 'Datei falsch bearbeitet', 'Zu langsam', 'Sonstiges']);
  });
});

describe('Rückmeldung: lokale Merkliste', () => {
  function memStore() {
    const m = new Map<string, string>();
    return { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v), m };
  }

  it('merkt die Wertung je Sitzung und Nachricht', () => {
    const st = memStore();
    const key = feedbackStorageKey('s1', item);
    expect(readRating(key, st)).toBeNull();
    writeRating(key, { rating: 'down', submitted: false }, st);
    expect(readRating(key, st)).toEqual({ rating: 'down', submitted: false });
    expect(feedbackStorageKey('s2', item)).not.toBe(key);
    expect(feedbackStorageKey('s1', { ...item, text: 'Neu erzeugt' })).not.toBe(key);
    // nur Kennungen und eine Prüfsumme im Schlüssel, kein Klartext
    expect(key).not.toContain('Kündigung');
  });

  it('übersteht fehlenden oder kaputten Speicher', () => {
    const broken = { getItem: () => { throw new Error('x'); }, setItem: () => { throw new Error('x'); } };
    expect(readRating('k', broken)).toBeNull();
    expect(() => writeRating('k', { rating: 'up', submitted: false }, broken)).not.toThrow();
    const st = memStore();
    st.setItem('k', '{kaputt');
    expect(readRating('k', st)).toBeNull();
  });
});

describe('Eval-Entwurf', () => {
  it('enthält id, title, category, prompt und eine Notiz', () => {
    const d = evalDraft({ id: 'ab12cd34-0000', day: '2026-11-20', model: 'testmodell', rating: 'down', reason: 'datei', question: 'Benenne alle PDFs nach Datum um.', answer: 'Erledigt.', tools: ['Glob', 'Move'], status: 'neu' });
    expect(d).toMatchObject({ id: 'rueckmeldung-ab12cd34', category: 'Rückmeldung', prompt: 'Benenne alle PDFs nach Datum um.' });
    expect(d.title).toBe('Benenne alle PDFs nach Datum um.');
    expect(d.note).toContain('Datei falsch bearbeitet');
    expect(d.note).toContain('Erledigt.');
    expect(d.note).toContain('Glob, Move');
  });
});
