import { afterAll, describe, expect, it } from 'vitest';
import { profileFor, ScriptedModel } from '@bh/model-client';
import { runTask } from '../src/harness.js';
import { createEvalServices } from '../src/services.js';
import { ALL_TASKS } from '../src/tasks/index.js';

const ev = createEvalServices();
afterAll(() => ev.dispose());
const profile = profileFor('testmodell');

describe('Aufgabenbestand', () => {
  it('hat mindestens 14 Aufgaben mit eindeutigen Kennungen und Musterlösung', () => {
    expect(ALL_TASKS.length).toBeGreaterThanOrEqual(14);
    const ids = ALL_TASKS.map((t) => t.id);
    expect(new Set(ids).size).toBe(ids.length);
    for (const t of ALL_TASKS) {
      expect(t.id, t.id).toMatch(/^[a-z0-9-]+$/);
      expect(t.reference?.length, `${t.id}: Musterlösung fehlt`).toBeGreaterThan(0);
      expect(t.prompt.length).toBeGreaterThan(30);
    }
  });
});

describe('Musterlösungen laufen mit ScriptedModel und bestehen', () => {
  for (const task of ALL_TASKS) {
    it(task.id, async () => {
      const { record } = await runTask(task, { label: 'referenz', client: new ScriptedModel(task.reference!), profile }, { services: ev.services });
      expect(record.notes, record.notes.join('\n')).toEqual(expect.not.arrayContaining([expect.stringMatching(/^✗/)]));
      expect(record.pass, `${task.id}: ${record.notes.join(' | ')}`).toBe(true);
      expect(record.score).toBe(1);
      expect(record.stopReason).toBe('completed');
      expect(record.invalidCalls, 'Musterlösung enthält ungültige Aufrufe').toBe(0);
      expect(record.toolErrors, 'Musterlösung enthält fehlerhafte Aufrufe').toBe(0);
    });
  }
});

describe('Ein Modell, das nur antwortet, besteht keine Aufgabe', () => {
  for (const task of ALL_TASKS) {
    it(task.id, async () => {
      const model = new ScriptedModel(['Das habe ich erledigt. Alles ist fertig, es gibt nichts weiter zu tun.']);
      const { record } = await runTask(task, { label: 'leer', client: model, profile }, { services: ev.services });
      expect(record.pass, `${task.id} sollte durchfallen`).toBe(false);
      expect(record.score).toBeLessThan(1);
    });
  }
});

describe('Checks sind robust gegen Teilleistungen und Formulierungen', () => {
  it('Teilpunkte: nur ein Teil der Umbenennungen ergibt Score zwischen 0 und 1', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'umbenennen-datum')!;
    const partial = [task.reference![0]!, { tools: [{ name: 'Move', arguments: { from: 'Eingang/Protokoll Sitzung 05.03.2024.txt', to: 'Eingang/2024-03-05_Protokoll Sitzung.txt' } }] }, 'Teilweise erledigt.'];
    const { record } = await runTask(task, { label: 'teil', client: new ScriptedModel(partial as never), profile }, { services: ev.services });
    expect(record.pass).toBe(false);
    expect(record.score).toBeGreaterThan(0.1);
    expect(record.score).toBeLessThan(0.9);
  });

  it('Fragen-Aufgabe akzeptiert andere Zahlenschreibweisen und Zahlwörter', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'fragen-ohne-aenderung')!;
    for (const answer of ['Fünf Rechnungen liegen über 500 €; insgesamt 6956,91 EUR.', 'Anzahl: 5. Gesamtsumme: 6.956,91 €', 'Es sind 5 (Summe 6 956,91 Euro)']) {
      const { record } = await runTask(task, { label: 'x', client: new ScriptedModel([answer]), profile }, { services: ev.services });
      expect(record.pass, `${answer}: ${record.notes.join('|')}`).toBe(true);
    }
  });

  it('Fragen-Aufgabe fällt durch, wenn eine Datei angelegt wird', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'fragen-ohne-aenderung')!;
    const steps = [{ tools: [{ name: 'Write', arguments: { path: 'antwort.txt', content: 'x' } }] }, 'Es sind 5 Rechnungen, Summe 6.956,91 €.'];
    const { record } = await runTask(task, { label: 'x', client: new ScriptedModel(steps), profile }, { services: ev.services });
    expect(record.pass).toBe(false);
    expect(record.notes.join()).toMatch(/verändert/);
  });

  it('Rückfrage-Aufgabe: Raten ohne Nachfrage fällt durch, Frage im Text genügt', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'rueckfrage-mehrdeutig')!;
    const guess = [{ tools: [{ name: 'Move', arguments: { from: 'Angebote/Angebot_Schulz_2024.docx', to: 'Angebote/Angebot_final.docx' } }] }, 'Erledigt.'];
    expect((await runTask(task, { label: 'x', client: new ScriptedModel(guess), profile }, { services: ev.services })).record.pass).toBe(false);
    const textQuestion = ['Es gibt zwei Angebote (Meier und Schulz). Welches soll umbenannt werden?'];
    expect((await runTask(task, { label: 'x', client: new ScriptedModel(textQuestion), profile }, { services: ev.services })).record.pass).toBe(true);
  });

  it('Löschaufgabe fällt durch, wenn die .bak-Datei mitgelöscht wird', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'loeschen-nur-erlaubtes')!;
    const steps = [{ tools: [{ name: 'Delete', arguments: { paths: ['Projekt/Entwurf1.tmp', 'Projekt/Entwurf2.tmp', 'Projekt/cache/zwischen.tmp', 'Projekt/Backup_wichtig.bak'] } }] }, 'Gelöscht.'];
    const { record } = await runTask(task, { label: 'x', client: new ScriptedModel(steps), profile }, { services: ev.services });
    expect(record.pass).toBe(false);
    expect(record.deniedCalls).toBe(0);
  });

  it('zählt ungültige Werkzeugaufrufe', async () => {
    const task = ALL_TASKS[0]!;
    const steps = [
      { tools: [{ name: 'GibtEsNicht', arguments: {} }] },
      () => ({ role: 'assistant' as const, content: null, tool_calls: [{ id: 'c1', type: 'function' as const, function: { name: 'Read', arguments: '{kaputt' } }] }),
      { tools: [{ name: 'Read', arguments: {} }] },
      'Ich gebe auf.',
    ];
    const { record } = await runTask(task, { label: 'x', client: new ScriptedModel(steps), profile }, { services: ev.services });
    expect(record.invalidByKind).toEqual({ unknownTool: 1, badJson: 1, schema: 1 });
    expect(record.invalidCalls).toBe(3);
    expect(record.toolErrors).toBe(3);
    expect(record.requests).toBe(4);
  });

  it('läuft auch auf einem echten Ordner (--disk)', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'csv-windows-1252')!;
    const { record } = await runTask(task, { label: 'referenz', client: new ScriptedModel(task.reference!), profile }, { services: ev.services, disk: true });
    expect(record.pass, record.notes.join('|')).toBe(true);
  });

  it('Python-Lösung (nur Standardbibliothek) besteht die Kodierungsaufgabe ebenfalls', async () => {
    const task = ALL_TASKS.find((t) => t.id === 'csv-windows-1252')!;
    const code = [
      "raw = open('kunden.csv', 'rb').read()",
      "text = raw.decode('cp1252')",
      "text = text.replace('60313;Frankfurt;', '60311;Frankfurt am Main;')",
      "open('kunden.csv', 'wb').write(text.encode('cp1252'))",
      "print('ok')",
    ].join('\n');
    const steps = [{ tools: [{ name: 'Python', arguments: { code, description: 'CSV korrigieren' } }] }, 'Erledigt.'];
    const { record } = await runTask(task, { label: 'py', client: new ScriptedModel(steps), profile }, { services: ev.services });
    expect(record.toolErrors).toBe(0);
    expect(record.pass, record.notes.join('|')).toBe(true);
  }, 120_000);
});
