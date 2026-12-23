import { errorResult, type PermissionMode, type Question, type TodoItem, type Tool } from '@bh/agent-core';

// ───────────────────────── Todo ─────────────────────────

export const TodoTool: Tool<{ todos: TodoItem[] }> = {
  name: 'Todo',
  label: 'Aufgabenliste',
  kind: 'meta',
  description: `Pflegt die sichtbare Aufgabenliste für mehrschrittige Arbeiten. Übergib immer die vollständige Liste.
- Nutze sie bei Aufgaben mit 3+ Schritten oder wenn der Nutzer mehrere Dinge auf einmal möchte.
- Status: "pending", "in_progress" (genau ein Punkt gleichzeitig), "completed" (sofort nach Erledigung abhaken).
- content: Imperativ ("Rechnungen auslesen"), activeForm: Verlaufsform ("Lese Rechnungen aus").`,
  parameters: {
    type: 'object',
    properties: {
      todos: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            content: { type: 'string' },
            status: { type: 'string', enum: ['pending', 'in_progress', 'completed'] },
            activeForm: { type: 'string' },
          },
          required: ['content', 'status'],
        },
      },
    },
    required: ['todos'],
  },
  title: (i) => `${i.todos?.filter((t) => t.status === 'completed').length ?? 0}/${i.todos?.length ?? 0} erledigt`,
  validate(i) {
    if (!Array.isArray(i.todos)) return 'todos muss eine Liste sein.';
    for (const t of i.todos) if (!['pending', 'in_progress', 'completed'].includes(t.status)) return `Ungültiger Status "${t.status}".`;
    return null;
  },
  async run(i, ctx) {
    let todos: TodoItem[] = i.todos.map((t) => ({ content: String(t.content), status: t.status, activeForm: t.activeForm }));
    // Nur ein Punkt, obwohl noch andere offen sind: gemeint ist dieser eine, die übrigen bleiben stehen
    const before = ctx.todos.get();
    const [one] = todos;
    if (one && todos.length === 1 && before.length > 1 && before.some((t) => t.status !== 'completed')) {
      const at = before.findIndex((t) => t.content === one.content || (!!one.activeForm && t.activeForm === one.activeForm));
      todos = at < 0 ? [...before, one] : before.map((t, n) => (n === at ? { ...t, status: one.status } : t));
    }
    ctx.todos.set(todos);
    const open = todos.filter((t) => t.status !== 'completed').length;
    const inProgress = todos.filter((t) => t.status === 'in_progress').length;
    return {
      content: `Aufgabenliste aktualisiert (${todos.length - open}/${todos.length} erledigt).${inProgress > 1 ? ' Hinweis: Es sollte immer nur ein Punkt "in_progress" sein.' : ''}`,
    };
  },
};

// ───────────────────────── Ask ─────────────────────────

export const AskTool: Tool<{ questions: Question[] }> = {
  name: 'Ask',
  label: 'Rückfrage',
  kind: 'meta',
  description: `Stellt dem Nutzer 1–4 Fragen mit Auswahlmöglichkeiten (der Nutzer kann immer auch frei antworten). Nur verwenden, wenn eine Entscheidung wirklich beim Nutzer liegt und sich nicht aus Dateien oder dem Auftrag ergibt. Empfohlene Option zuerst nennen und mit "(empfohlen)" markieren.`,
  parameters: {
    type: 'object',
    properties: {
      questions: {
        type: 'array',
        items: {
          type: 'object',
          properties: {
            question: { type: 'string', description: 'Vollständige Frage' },
            header: { type: 'string', description: 'Kurzes Stichwort (max. 12 Zeichen)' },
            options: {
              type: 'array',
              items: { type: 'object', properties: { label: { type: 'string' }, description: { type: 'string' } }, required: ['label'] },
            },
            multiSelect: { type: 'boolean' },
          },
          required: ['question', 'options'],
        },
      },
    },
    required: ['questions'],
  },
  isEnabled: ({ isSubagent }) => !isSubagent,
  title: (i) => i.questions?.[0]?.question ?? 'Rückfrage',
  validate(i) {
    if (!i.questions?.length) return 'Mindestens eine Frage angeben.';
    if (i.questions.length > 4) return 'Höchstens 4 Fragen auf einmal.';
    for (const q of i.questions) if (!q.options?.length) return `Frage "${q.question}" braucht Antwortoptionen.`;
    return null;
  },
  async run(i, ctx) {
    const qs = i.questions.map((q) => ({ ...q, header: q.header ?? q.question.slice(0, 12) }));
    const answers = await ctx.host.askUser(qs, ctx.signal);
    return {
      content: qs.map((q, idx) => `Frage: ${q.question}\nAntwort: ${(answers[idx] ?? []).join(', ') || '(keine Antwort)'}`).join('\n\n'),
    };
  },
};

// ───────────────────────── Task (Unteragent) ─────────────────────────

export const TaskTool: Tool<{ description: string; prompt: string; type?: 'recherche' | 'allgemein'; agent?: string }> = {
  name: 'Task',
  label: 'Unteragent',
  kind: 'meta',
  description: `Startet einen Unteragenten mit eigenem Kontext für eine abgegrenzte Teilaufgabe. Er arbeitet selbstständig und liefert einen Bericht zurück.
- Gut für: umfangreiche Recherche in vielen Dateien (hält deinen Kontext schlank), mehrere unabhängige Teilaufgaben parallel (mehrere Task-Aufrufe in einer Antwort).
- type "recherche" (Standard): nur lesen. "allgemein": darf auch Dateien ändern (mit denselben Rückfragen wie du).
- agent: Name eines spezialisierten Agenten (eigene Rolle, Werkzeuge, ggf. Modell), falls einer passt.
- Der Unteragent kennt das bisherige Gespräch nicht: Beschreibe im prompt alles Nötige (Ziel, relevante Pfade, gewünschtes Ergebnis/Format).`,
  parameters: {
    type: 'object',
    properties: {
      description: { type: 'string', description: 'Kurzbeschreibung in 3–6 Wörtern' },
      prompt: { type: 'string', description: 'Vollständiger Auftrag' },
      type: { type: 'string', enum: ['recherche', 'allgemein'] },
      agent: { type: 'string', description: 'Name eines spezialisierten Agenten (siehe Systemprompt), optional' },
    },
    required: ['description', 'prompt'],
  },
  isEnabled: ({ isSubagent }) => !isSubagent,
  title: (i) => (i.agent ? `${i.agent}: ${i.description}` : i.description),
  async run(i, ctx) {
    if (!ctx.spawnSubagent) return errorResult('Unteragenten sind hier nicht verfügbar.');
    const report = await ctx.spawnSubagent({ description: i.description, prompt: i.prompt, type: i.type ?? 'recherche', agent: i.agent });
    return { content: report };
  },
};

// ───────────────────────── ExitPlanMode ─────────────────────────

export const ExitPlanModeTool: Tool<{ plan: string }> = {
  name: 'ExitPlanMode',
  label: 'Plan vorlegen',
  kind: 'meta',
  description: `Legt dem Nutzer im Planmodus deinen Plan zur Freigabe vor (Markdown: Ziel, Schritte, betroffene Dateien, erwartetes Ergebnis). Nach Freigabe darfst du ihn umsetzen.`,
  parameters: { type: 'object', properties: { plan: { type: 'string' } }, required: ['plan'] },
  isEnabled: ({ isSubagent }) => !isSubagent,
  title: () => 'Plan zur Freigabe',
  async run(i, ctx) {
    const r = await ctx.host.approvePlan(i.plan, ctx.signal);
    if (!r.approved) {
      return { content: `Der Nutzer hat den Plan nicht freigegeben.${r.feedback ? ` Rückmeldung: ${r.feedback}` : ''} Bleibe im Planmodus und überarbeite den Plan.` };
    }
    const mode: PermissionMode = r.mode && r.mode !== 'plan' ? r.mode : 'ask';
    ctx.setMode(mode);
    return { content: `Plan freigegeben${r.feedback ? ` (Hinweis: ${r.feedback})` : ''}. Setze ihn jetzt um und halte die Aufgabenliste aktuell.` };
  },
};

// ───────────────────────── Skill ─────────────────────────

export const SkillTool: Tool<{ name: string }> = {
  name: 'Skill',
  label: 'Skill',
  kind: 'meta',
  description: `Lädt einen Skill (gespeicherte Arbeitsanleitung, siehe Liste im Systemprompt). Danach den Anweisungen des Skills folgen.`,
  parameters: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
  isEnabled: () => true,
  title: (i) => i.name,
  async run(i, ctx) {
    if (!ctx.skills) return errorResult('Keine Skills verfügbar.');
    const s = await ctx.skills.load(i.name);
    if (!s) return errorResult(`Skill "${i.name}" nicht gefunden. Verfügbar: ${ctx.skills.list().map((x) => x.name).join(', ') || 'keine'}`);
    const files = Object.entries(s.files ?? {});
    return {
      content: `# Skill: ${s.name}\n${s.content}${
        files.length ? `\n\n## Zusätzliche Dateien des Skills\n${files.map(([p, c]) => `### ${p}\n${c.length > 20_000 ? c.slice(0, 20_000) + '\n…(gekürzt)' : c}`).join('\n\n')}` : ''
      }`,
    };
  },
};

// ───────────────────────── Memory ─────────────────────────

interface MemoryInput {
  action: 'list' | 'view' | 'save' | 'delete';
  name?: string;
  description?: string;
  content?: string;
}

export const MemoryTool: Tool<MemoryInput> = {
  name: 'Memory',
  label: 'Gedächtnis',
  kind: 'meta',
  description: `Persönliches Gedächtnis für diesen Nutzer (sitzungsübergreifend).
- save: Eintrag anlegen/aktualisieren (name als kurzer Schlüssel in Kleinbuchstaben mit Bindestrichen, description einzeilig, content die Tatsache). Speichere Vorlieben ("Berichte immer mit Quellenangabe"), Korrekturen und Fakten über den Nutzer/seine Arbeit — nicht, was in Dateien steht.
- view: Eintrag lesen · list: alle Einträge · delete: Eintrag entfernen (bei veralteten/falschen Infos).
- Für Wissen, das auch Kollegen nutzen sollen, gibt es die Wissenssammlungen (KnowledgeSave).`,
  parameters: {
    type: 'object',
    properties: {
      action: { type: 'string', enum: ['list', 'view', 'save', 'delete'] },
      name: { type: 'string' },
      description: { type: 'string' },
      content: { type: 'string' },
    },
    required: ['action'],
  },
  isEnabled: () => true,
  title: (i) => `${{ list: 'Einträge anzeigen', view: 'Lesen', save: 'Merken', delete: 'Vergessen' }[i.action] ?? i.action}${i.name ? `: ${i.name}` : ''}`,
  async run(i, ctx) {
    const m = ctx.memory;
    if (!m) return errorResult('Das Gedächtnis ist nicht verfügbar.');
    switch (i.action) {
      case 'list': {
        const all = await m.list();
        return { content: all.length ? all.map((e) => `- ${e.name}: ${e.description}`).join('\n') : 'Das Gedächtnis ist leer.' };
      }
      case 'view': {
        const e = (await m.list()).find((x) => x.name === i.name);
        return e ? { content: `${e.name} — ${e.description}\n\n${e.content}` } : errorResult(`Kein Eintrag "${i.name}".`);
      }
      case 'save': {
        if (!i.name || !i.content) return errorResult('Für save sind name und content nötig.');
        const name = i.name.toLowerCase().replace(/[^a-z0-9äöüß]+/g, '-').replace(/^-|-$/g, '');
        await m.save({ name, description: i.description || i.content.slice(0, 100), content: i.content });
        return { content: `Gemerkt: ${name}` };
      }
      case 'delete':
        return (await m.delete(i.name ?? '')) ? { content: `Vergessen: ${i.name}` } : errorResult(`Kein Eintrag "${i.name}".`);
    }
  },
};

// ───────────────────────── ToolSearch ─────────────────────────

function summarizeSchema(t: Tool): string {
  const props = Object.entries(t.parameters.properties ?? {});
  const req = new Set(t.parameters.required ?? []);
  return props.map(([k, v]) => `${k}${req.has(k) ? '' : '?'}: ${(Array.isArray(v.type) ? v.type.join('|') : v.type) ?? 'any'}${v.description ? ` – ${v.description}` : ''}`).join('; ');
}

export const ToolSearchTool: Tool<{ query: string; max_results?: number }> = {
  name: 'ToolSearch',
  label: 'Werkzeuge laden',
  kind: 'meta',
  description: `Findet und lädt zurückgestellte Werkzeuge (z. B. von angebundenen Firmensystemen). "select:Name1,Name2" lädt genau diese; sonst Suche per Stichwort. Geladene Werkzeuge sind ab dem nächsten Schritt nutzbar.`,
  parameters: {
    type: 'object',
    properties: { query: { type: 'string' }, max_results: { type: 'integer', description: 'Standard 5' } },
    required: ['query'],
  },
  title: (i) => i.query,
  async run(i, ctx) {
    const all = ctx.deferred.list();
    if (!all.length) return { content: 'Es gibt keine zurückgestellten Werkzeuge; alle sind bereits geladen.' };
    let found: Tool[];
    if (i.query.startsWith('select:')) {
      const names = i.query.slice(7).split(',').map((s) => s.trim()).filter(Boolean);
      found = all.filter((t) => names.includes(t.name));
    } else {
      const words = i.query.toLowerCase().split(/\s+/).filter(Boolean);
      found = all
        .map((t) => {
          const hay = `${t.name} ${t.label} ${t.description}`.toLowerCase();
          return { t, score: words.reduce((s, w) => s + (t.name.toLowerCase().includes(w) ? 3 : 0) + (hay.includes(w) ? 1 : 0), 0) };
        })
        .filter((x) => x.score > 0)
        .sort((a, b) => b.score - a.score)
        .slice(0, Math.min(i.max_results ?? 5, 20))
        .map((x) => x.t);
    }
    if (!found.length) return { content: `Kein passendes Werkzeug für "${i.query}". Verfügbar: ${all.map((t) => t.name).join(', ')}` };
    ctx.deferred.activate(found.map((t) => t.name));
    return { content: `Geladen (ab jetzt nutzbar):\n${found.map((t) => `- ${t.name}: ${t.description.slice(0, 300)}\n  Parameter: ${summarizeSchema(t) || 'keine'}`).join('\n')}` };
  },
};
