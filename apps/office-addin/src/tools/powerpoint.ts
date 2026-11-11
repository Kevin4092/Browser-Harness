import { errorResult, textResult } from '@bh/agent-core';
import type { OfficeHost } from '../office/host.js';
import { clip, obj, plural, type HostTool, type ToolEnv } from './common.js';
import { wrapErrors } from './word.js';

export function createPowerPointTools(host: OfficeHost, env: ToolEnv): HostTool[] {
  const ppt = host.powerpoint;
  if (!ppt) return [];
  const doc = env.docName;

  const PptRead: HostTool<{ slide?: number }> = {
    name: 'PptRead',
    label: 'Folien lesen',
    kind: 'read',
    description: 'Liest die Folien der Präsentation mit dem Text jeder Form (Titel, Inhalte). Folien sind ab 1 nummeriert. Mit slide nur eine Folie.',
    parameters: obj({ slide: { type: 'integer', description: 'Nur diese Folie (ab 1)' } }),
    title: (i) => (i.slide ? `Liest Folie ${i.slide}` : `Liest ${doc}`),
    async run(input) {
      const slides = await ppt.slides();
      const chosen = input.slide ? slides.filter((s) => s.index === input.slide) : slides;
      if (!chosen.length) return textResult(input.slide ? `Folie ${input.slide} gibt es nicht (Folien: ${slides.length}).` : 'Die Präsentation hat keine Folien.');
      return textResult(
        `${plural(slides.length, 'Folie', 'Folien')}:\n` +
          chosen.map((s) => `--- Folie ${s.index} ---\n${s.shapes.filter((x) => x.text.trim()).map((x) => `${x.name}: ${x.text}`).join('\n') || '(kein Text)'}`).join('\n'),
      );
    },
  };

  const PptAddSlide: HostTool<{ title: string; bullets?: string[] }> = {
    name: 'PptAddSlide',
    label: 'Folie hinzufügen',
    kind: 'write',
    description: 'Hängt eine neue Folie mit Titel und Aufzählungspunkten ans Ende der Präsentation an (Layout „Titel und Inhalt“).',
    parameters: obj(
      {
        title: { type: 'string', description: 'Folientitel' },
        bullets: { type: 'array', items: { type: 'string' }, description: 'Aufzählungspunkte' },
      },
      ['title'],
    ),
    title: (i) => `Fügt die Folie „${clip(String(i.title ?? ''), 40)}“ hinzu`,
    preview: async (i) => ({ type: 'create', path: `${doc} · neue Folie`, content: `# ${i.title}\n${(i.bullets ?? []).map((b: string) => `- ${b}`).join('\n')}` }),
    async run(input) {
      const n = await ppt.addSlide(input.title, input.bullets ?? []);
      return textResult(`Folie ${n} hinzugefügt.`);
    },
  };

  const PptReplaceText: HostTool<{ find: string; replacement: string; all?: boolean; match_case?: boolean }> = {
    name: 'PptReplaceText',
    label: 'Text ersetzen',
    kind: 'write',
    description: 'Ersetzt Text in allen Folien (Standard: alle Treffer; all=false nur den ersten). Meldet die Anzahl der Ersetzungen.',
    parameters: obj(
      {
        find: { type: 'string' },
        replacement: { type: 'string' },
        all: { type: 'boolean' },
        match_case: { type: 'boolean' },
      },
      ['find', 'replacement'],
    ),
    title: (i) => `Ersetzt „${clip(String(i.find ?? ''), 30)}“ in ${doc}`,
    validate: (i) => (!String(i.find ?? '').length ? 'Suchtext fehlt.' : null),
    async preview(input) {
      const slides = await ppt.slides();
      const esc = input.find.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(esc, `g${input.match_case ? '' : 'i'}`);
      const before: string[] = [];
      const after: string[] = [];
      for (const s of slides) {
        for (const sh of s.shapes) {
          for (const line of sh.text.split('\n')) {
            re.lastIndex = 0;
            if (re.test(line)) {
              before.push(`Folie ${s.index}: ${line}`);
              after.push(`Folie ${s.index}: ${line.replace(re, () => input.replacement)}`);
            }
          }
        }
      }
      if (!before.length) return { type: 'text', text: `Keine Treffer für „${input.find}“.` };
      return { type: 'diff', path: doc, before: before.slice(0, 20).join('\n'), after: after.slice(0, 20).join('\n') };
    },
    async run(input) {
      const n = await ppt.replaceText(input.find, input.replacement, { all: input.all !== false, matchCase: input.match_case });
      return n ? textResult(`${plural(n, 'Stelle', 'Stellen')} ersetzt.`) : errorResult(`Keine Treffer für "${input.find}".`);
    },
  };

  return [PptRead, PptAddSlide, PptReplaceText].map(wrapErrors);
}
