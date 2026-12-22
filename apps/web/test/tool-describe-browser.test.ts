import { describe, expect, it } from 'vitest';
import type { ToolEntry } from '../src/agent/protocol';
import { describeTool } from '../src/state/tool-describe';

const entry = (input: object, content?: string) => ({ id: '1', call: { id: '1', name: 'BrowserAct', label: '', title: '', input, kind: 'write' }, ...(content ? { result: { content } } : {}) }) as unknown as ToolEntry;

describe('Werkzeugzeilen für den Browser', () => {
  it('zeigen die Beschriftung statt der Kennung', () => {
    expect(describeTool(entry({ action: 'click', ref: 'e10' }))).toEqual({ icon: 'web', verb: 'Klickt im Browser', object: undefined });
    expect(describeTool(entry({ action: 'click', ref: 'e10' }, 'Geklickt: Knopf „Ticket anlegen“.\nJetzt auf: Tab t3: „Tickets“'))).toMatchObject({ verb: 'Klickt im Browser auf', object: 'Ticket anlegen' });
    expect(describeTool(entry({ action: 'type', ref: 'e4', text: 'Hallo' }))).toMatchObject({ verb: 'Tippt im Browser', object: 'Hallo' });
  });
});
