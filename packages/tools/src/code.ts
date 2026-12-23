import { errorResult, type Tool, type ToolContext } from '@bh/agent-core';

function summarizeChanges(changes: { path: string; change: string }[]): string {
  if (!changes.length) return '';
  const labels: Record<string, string> = { created: 'neu', modified: 'geändert', deleted: 'gelöscht (Papierkorb)' };
  const shown = changes.slice(0, 50).map((c) => `- ${c.path} (${labels[c.change] ?? c.change})`);
  return `\n\nGeänderte Dateien:\n${shown.join('\n')}${changes.length > 50 ? `\n…und ${changes.length - 50} weitere` : ''}`;
}

function emitChanged(ctx: ToolContext, changes: { path: string }[]) {
  if (changes.length) ctx.emit({ type: 'files_changed', paths: [...new Set(changes.map((c) => c.path))] });
}

interface PythonInput {
  code: string;
  description?: string;
  timeout_seconds?: number;
  run_in_background?: boolean;
}

export const PythonTool: Tool<PythonInput> = {
  name: 'Python',
  label: 'Python',
  kind: 'write',
  readOnlyCapable: true,
  description: `Führt Python 3 im Browser aus (Pyodide). Der Arbeitsordner liegt unter /work (aktuelles Verzeichnis); dort gelesene und geschriebene Dateien sind die echten Dateien des Nutzers.
- Verfügbar: pandas, numpy, matplotlib, openpyxl (Excel mit Formatierung), python-docx (Word), python-pptx (PowerPoint), XlsxWriter, Standardbibliothek. Kein Internet, keine Systemprogramme.
- Neue Word-, Excel-, PowerPoint- und PDF-Dateien baut CreateDocument fertig gestaltet, vorhandene ändern OfficeEdit (Texte, Zellen), SlidesEdit (Folien) und OfficeScript (Aussehen, Diagrammfarben), soweit vorhanden; Python dafür nur, wenn das nicht reicht.
- Ideal für: Auswertungen und Berechnungen, Tabellen zusammenführen, viele Dateien umbenennen/umwandeln, Word/Excel ändern ohne Formatverlust, Diagramme (plt.show() bzw. offene Figuren werden angezeigt; als Datei gespeicherte Bilder siehst du erst mit Read).
- Gib Ergebnisse mit print() aus. Jeder Aufruf startet frisch (keine Variablen aus früheren Aufrufen).
- Gelöschte Dateien landen im Papierkorb; alle Änderungen lassen sich zurückspulen.
- Lange Läufe (z. B. hunderte Dateien verarbeiten) mit run_in_background: true starten; Ausgabe dann mit JobOutput abholen, Abbruch mit JobStop.`,
  parameters: {
    type: 'object',
    properties: {
      code: { type: 'string', description: 'Python-Code' },
      description: { type: 'string', description: 'Was der Code tut (für den Nutzer, 5–10 Wörter)' },
      timeout_seconds: { type: 'integer', description: 'Zeitlimit (Standard 120, max. 600; im Hintergrund bis 3600)' },
      run_in_background: { type: 'boolean', description: 'Im Hintergrund ausführen und sofort weiterarbeiten' },
    },
    required: ['code'],
  },
  isEnabled: ({ services }) => !!services.python,
  title: (i) => i.description || i.code.split('\n').find((l) => l.trim() && !l.trim().startsWith('#'))?.trim().slice(0, 80) || 'Python',
  async preview(i) {
    return { type: 'code', language: 'python', code: i.code, description: i.description };
  },
  async run(i, ctx) {
    const readOnly = ctx.mode === 'plan' || ctx.mode === 'readonly';
    if (i.run_in_background) {
      const job = ctx.jobs.start('python', i.description || 'Python', async (signal, append) => {
        const { fs, changes } = ctx.workspace.asFileSystem(readOnly);
        const r = await ctx.services.python!.run(i.code, {
          fs,
          readOnly,
          signal,
          timeoutMs: Math.min(i.timeout_seconds ?? 3600, 3600) * 1000,
          onOutput: (_s, t) => append(t),
        });
        if (r.result && r.result !== 'None') append(`→ ${r.result}\n`);
        if (r.error) append(`[Fehler]\n${r.error}\n`);
        const all = changes.length ? changes : (r.changedFiles ?? []);
        emitChanged(ctx, all);
        return { ok: !r.error, summary: summarizeChanges(all).trim() + `\n(Laufzeit ${(r.durationMs / 1000).toFixed(1)} s)` };
      });
      return { content: `Hintergrundaufgabe ${job.id} gestartet (${job.title}). Ausgabe mit JobOutput {"id": "${job.id}"} abholen.` };
    }
    const { fs, changes } = ctx.workspace.asFileSystem(readOnly);
    const r = await ctx.services.python!.run(i.code, {
      fs,
      readOnly,
      signal: ctx.signal,
      timeoutMs: Math.min(i.timeout_seconds ?? 120, 600) * 1000,
    });
    const all = changes.length ? changes : (r.changedFiles ?? []);
    emitChanged(ctx, all);
    let out = '';
    if (r.stdout) out += r.stdout.trimEnd();
    if (r.result && r.result !== 'None') out += `${out ? '\n' : ''}→ ${r.result}`;
    if (r.stderr.trim()) out += `\n[stderr]\n${r.stderr.trimEnd()}`;
    if (r.error) out += `\n[Fehler]\n${r.error}`;
    if (r.images?.length) out += `\n(${r.images.length} Diagramm${r.images.length === 1 ? '' : 'e'} erzeugt und dem Nutzer angezeigt)`;
    out = (out.trim() || '(keine Ausgabe)') + summarizeChanges(all) + `\n(Laufzeit ${(r.durationMs / 1000).toFixed(1)} s)`;
    return {
      content: out,
      isError: !!r.error && !r.stdout,
      images: r.images,
      display: { type: 'code-run', language: 'python', code: i.code, stdout: r.stdout + (r.error ? `\n${r.error}` : ''), stderr: r.stderr, images: r.images },
    };
  },
};

interface ShellInput {
  command: string;
  description?: string;
  cwd?: string;
  timeout_seconds?: number;
  run_in_background?: boolean;
}

export const ShellTool: Tool<ShellInput> = {
  name: 'Shell',
  label: 'Shell',
  kind: 'write',
  readOnlyCapable: true,
  description: `Führt Befehle in einer simulierten Bash aus (im Browser, keine echte Kommandozeile). Arbeitsordner = /work.
- Verfügbar sind gängige Unix-Befehle (ls, cat, head, tail, grep, sed, awk, find, sort, uniq, wc, cut, tr, xargs, mv, cp, rm, mkdir, echo, printf, …) mit Pipes, Umleitungen, Schleifen und Variablen; python3 ist angebunden.
- Nicht verfügbar: git, npm, Netzwerk, Programme installieren.
- Für Dateiinhalte und Suche sind Read/Grep/Glob meist besser; Shell ist gut für Massenoperationen und kurze Pipelines.
- rm verschiebt in den Papierkorb.
- Lange Läufe mit run_in_background: true; Ausgabe mit JobOutput.`,
  parameters: {
    type: 'object',
    properties: {
      command: { type: 'string' },
      description: { type: 'string', description: 'Was der Befehl tut (5–10 Wörter)' },
      cwd: { type: 'string', description: 'Unterordner als Arbeitsverzeichnis' },
      timeout_seconds: { type: 'integer' },
      run_in_background: { type: 'boolean' },
    },
    required: ['command'],
  },
  isEnabled: ({ services }) => !!services.shell,
  targets: (i) => [`cmd:${i.command}`],
  title: (i) => i.description || i.command.slice(0, 80),
  async preview(i) {
    return { type: 'code', language: 'bash', code: i.command, description: i.description };
  },
  async run(i, ctx) {
    const readOnly = ctx.mode === 'plan' || ctx.mode === 'readonly';
    if (i.run_in_background) {
      const job = ctx.jobs.start('shell', i.description || i.command.slice(0, 60), async (signal, append) => {
        const { fs, changes } = ctx.workspace.asFileSystem(readOnly);
        const r = await ctx.services.shell!.run(i.command, { fs, readOnly, cwd: i.cwd, signal, timeoutMs: Math.min(i.timeout_seconds ?? 3600, 3600) * 1000 });
        append(r.stdout);
        if (r.stderr.trim()) append(`[stderr]\n${r.stderr}`);
        const all = changes.length ? changes : (r.changedFiles ?? []);
        emitChanged(ctx, all);
        return { ok: r.exitCode === 0, summary: `(Exit-Code ${r.exitCode})${summarizeChanges(all)}` };
      });
      return { content: `Hintergrundaufgabe ${job.id} gestartet (${job.title}). Ausgabe mit JobOutput {"id": "${job.id}"} abholen.` };
    }
    const { fs, changes } = ctx.workspace.asFileSystem(readOnly);
    const r = await ctx.services.shell!.run(i.command, {
      fs,
      readOnly,
      cwd: i.cwd,
      signal: ctx.signal,
      timeoutMs: Math.min(i.timeout_seconds ?? 60, 600) * 1000,
    });
    const all = changes.length ? changes : (r.changedFiles ?? []);
    emitChanged(ctx, all);
    let out = r.stdout.trimEnd();
    if (r.stderr.trim()) out += `${out ? '\n' : ''}[stderr]\n${r.stderr.trimEnd()}`;
    out = (out || '(keine Ausgabe)') + (r.exitCode !== 0 ? `\n(Exit-Code ${r.exitCode})` : '') + summarizeChanges(all);
    return {
      content: out,
      isError: r.exitCode !== 0 && !r.stdout.trim(),
      display: { type: 'code-run', language: 'bash', code: i.command, stdout: r.stdout, stderr: r.stderr },
    };
  },
};

export const JobOutputTool: Tool<{ id: string; wait_seconds?: number }> = {
  name: 'JobOutput',
  label: 'Hintergrund-Ausgabe',
  kind: 'read',
  description: 'Holt neue Ausgabe einer Hintergrundaufgabe (seit dem letzten Abruf) und ihren Status. wait_seconds wartet bis zu so lange auf das Ende (max. 300).',
  parameters: { type: 'object', properties: { id: { type: 'string' }, wait_seconds: { type: 'integer' } }, required: ['id'] },
  isEnabled: ({ services }) => !!services.python || !!services.shell,
  title: (i) => i.id,
  async run(i, ctx) {
    const r = await ctx.jobs.output(i.id, Math.min(i.wait_seconds ?? 0, 300) * 1000);
    if (!r) return errorResult(`Keine Hintergrundaufgabe ${i.id}. Vorhanden: ${ctx.jobs.list().map((j) => j.id).join(', ') || 'keine'}`);
    const status = { running: 'läuft noch', done: 'fertig', failed: 'fehlgeschlagen', stopped: 'abgebrochen' }[r.job.status];
    return { content: `${r.job.id} (${r.job.title}): ${status}\n${r.newOutput.trim() || '(keine neue Ausgabe)'}` };
  },
};

export const JobStopTool: Tool<{ id: string }> = {
  name: 'JobStop',
  label: 'Hintergrund beenden',
  kind: 'meta',
  description: 'Bricht eine laufende Hintergrundaufgabe ab.',
  parameters: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
  isEnabled: ({ services }) => !!services.python || !!services.shell,
  title: (i) => i.id,
  async run(i, ctx) {
    return ctx.jobs.stop(i.id) ? { content: `${i.id} wurde abgebrochen.` } : errorResult(`${i.id} läuft nicht (mehr).`);
  },
};

export { errorResult };
