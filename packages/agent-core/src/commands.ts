import type { SkillInfo } from '@bh/model-client';

export interface BuiltinCommand {
  name: string;
  aliases?: string[];
  args?: string;
  description: string;
}

/** Eingebaute Slash-Befehle; die Oberfläche führt sie aus. */
export const BUILTIN_COMMANDS: BuiltinCommand[] = [
  { name: 'neu', aliases: ['clear', 'new'], description: 'Neue Sitzung beginnen' },
  { name: 'plan', description: 'Planmodus ein/aus: erst planen, dann nach Freigabe ändern' },
  { name: 'modus', args: '[lesen|fragen|auto|plan]', description: 'Berechtigungsmodus wechseln' },
  { name: 'komprimieren', aliases: ['compact'], args: '[Hinweise]', description: 'Verlauf zusammenfassen, um Platz im Kontext zu schaffen' },
  { name: 'zurück', aliases: ['zurueck', 'rewind'], description: 'Zu einem früheren Schritt zurückkehren (Dateien und Verlauf)' },
  { name: 'init', description: 'Ordner untersuchen und eine ANWEISUNGEN.md mit Hinweisen für den Assistenten anlegen' },
  { name: 'ordner', aliases: ['add-dir'], description: 'Weiteren Arbeitsordner hinzufügen' },
  { name: 'gedächtnis', aliases: ['gedaechtnis', 'memory'], description: 'Gedächtnis anzeigen und bearbeiten' },
  { name: 'skills', description: 'Verfügbare Skills anzeigen' },
  { name: 'stil', args: '[standard|kurz|erklaerend]', description: 'Ausgabestil wechseln' },
  { name: 'kosten', aliases: ['cost', 'verbrauch'], description: 'Tokenverbrauch der Sitzung anzeigen' },
  { name: 'index', description: 'Semantischen Suchindex für den Ordner aufbauen' },
  { name: 'kontext', aliases: ['context'], description: 'Zeigen, was den Kontext füllt (Systemprompt, Werkzeuge, Anweisungen, Verlauf)' },
  { name: 'export', description: 'Sitzung weitergeben (Sitzungsdatei oder Markdown)' },
  { name: 'abzweigen', aliases: ['fork'], description: 'Neue Sitzung mit dem bisherigen Gespräch beginnen' },
  { name: 'prüfen', aliases: ['pruefen', 'review'], description: 'Alle Änderungen dieser Sitzung vom Assistenten prüfen lassen' },
  { name: 'denken', aliases: ['think'], args: '[an|aus|auto]', description: 'Denkmodus des Modells umschalten' },
  { name: 'modell', aliases: ['model'], args: '[Name]', description: 'Modell wechseln' },
  { name: 'befehle', aliases: ['commands'], description: 'Eigene Befehle anzeigen' },
  { name: 'agenten', aliases: ['agents'], description: 'Eigene Unteragenten anzeigen' },
  { name: 'hooks', description: 'Aktive Hooks anzeigen' },
  { name: 'rechte', aliases: ['permissions'], description: 'Berechtigungsregeln anzeigen und bearbeiten' },
  { name: 'mcp', description: 'Angebundene Systeme (MCP) mit Werkzeugen, Ressourcen und Prompts anzeigen' },
  { name: 'aufgaben', aliases: ['jobs', 'tasks'], description: 'Hintergrundaufgaben anzeigen' },
  { name: 'umbenennen', aliases: ['rename'], args: '<Titel>', description: 'Sitzung umbenennen' },
  { name: 'hilfe', aliases: ['help'], description: 'Hilfe und Beispiele' },
];

export type ParsedCommand =
  | { kind: 'builtin'; name: string; args: string }
  | { kind: 'command'; command: string; args: string }
  | { kind: 'skill'; skill: string; args: string }
  | { kind: 'unknown'; name: string; args: string };

export interface CommandInfo {
  name: string;
  description: string;
  argumentHint?: string;
}

export function parseSlashCommand(text: string, skills: SkillInfo[] = [], commands: CommandInfo[] = []): ParsedCommand | null {
  const m = /^\/([\p{L}\p{N}_:.-]+)(?:\s+([\s\S]*))?$/u.exec(text.trim());
  if (!m) return null;
  const name = m[1]!.toLowerCase();
  const args = (m[2] ?? '').trim();
  const builtin = BUILTIN_COMMANDS.find((c) => c.name === name || c.aliases?.includes(name));
  if (builtin) return { kind: 'builtin', name: builtin.name, args };
  const cmd = commands.find((c) => c.name.toLowerCase() === name);
  if (cmd) return { kind: 'command', command: cmd.name, args };
  const skill = skills.find((s) => s.name.toLowerCase() === name);
  if (skill) return { kind: 'skill', skill: skill.name, args };
  return { kind: 'unknown', name, args };
}

/** Vorschläge für die Autovervollständigung */
export function completeCommands(prefix: string, skills: SkillInfo[] = [], commands: CommandInfo[] = []): { name: string; description: string; args?: string }[] {
  const p = prefix.replace(/^\//, '').toLowerCase();
  const all = [
    ...BUILTIN_COMMANDS.map((c) => ({ name: c.name, description: c.description, args: c.args })),
    ...commands.map((c) => ({ name: c.name, description: c.description, args: c.argumentHint })),
    ...skills.map((s) => ({ name: s.name, description: `Skill: ${s.description}`, args: '[Auftrag]' })),
  ];
  return all.filter((c) => c.name.toLowerCase().startsWith(p));
}

export const INIT_PROMPT = `Untersuche den Arbeitsordner und lege eine Datei ANWEISUNGEN.md in der Wurzel an (oder ergänze eine vorhandene), die künftigen Sitzungen hilft. Gehe so vor:
1. Verschaffe dir einen Überblick über die Ordnerstruktur und die wichtigsten Dateiarten (List, Glob).
2. Lies einige typische Dateien, um Zweck, Benennungsschema und Inhalte zu verstehen.
3. Schreibe ANWEISUNGEN.md auf Deutsch, kurz und konkret: Zweck des Ordners, Aufbau (welche Unterordner wofür), Benennungsregeln, wichtige Dateien, Besonderheiten (z. B. Vorlagen, die nicht geändert werden dürfen), typische Aufgaben.
Erfinde nichts; schreibe nur, was du in den Dateien gesehen hast.`;

export function skillInvocationPrompt(skill: string, args: string): string {
  return `Nutze den Skill "${skill}" (lade ihn zuerst mit dem Werkzeug Skill).${args ? `\nAuftrag: ${args}` : ''}`;
}

export const MODE_ALIASES: Record<string, 'readonly' | 'ask' | 'auto' | 'plan'> = {
  lesen: 'readonly',
  readonly: 'readonly',
  'nur-lesen': 'readonly',
  fragen: 'ask',
  ask: 'ask',
  auto: 'auto',
  automatisch: 'auto',
  plan: 'plan',
  planen: 'plan',
};
