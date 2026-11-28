import { type ChatMessage, estimateTokens, type ModelClient, type ModelProfile } from '@bh/model-client';

export function messageText(m: ChatMessage): string {
  const c = typeof m.content === 'string' ? m.content : (m.content ?? []).map((p) => (p.type === 'text' ? p.text : '[Bild]')).join('\n');
  const calls = m.tool_calls?.map((t) => `${t.function.name}(${t.function.arguments})`).join('\n') ?? '';
  return [c, calls].filter(Boolean).join('\n');
}

/** Bild ≈ 1000 Token als grobe Schätzung */
export function estimateMessages(messages: ChatMessage[], profile: ModelProfile): number {
  let n = 0;
  for (const m of messages) {
    n += 4 + estimateTokens(messageText(m), profile);
    if (Array.isArray(m.content)) n += m.content.filter((p) => p.type === 'image_url').length * 1000;
  }
  return n;
}

/**
 * Index, ab dem Nachrichten erhalten bleiben: der Beginn der letzten
 * `keepUserTurns` Nutzer-Züge. So bleiben Tool-Aufrufe und -Ergebnisse gepaart.
 */
export function splitPointForCompaction(messages: ChatMessage[], keepUserTurns = 1): number {
  let seen = 0;
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]!;
    if (m.role === 'user' && !isSyntheticUser(m)) {
      seen++;
      if (seen >= keepUserTurns) return i;
    }
  }
  return 0;
}

export const SUMMARY_PREFIX = '[Zusammenfassung des bisherigen Gesprächs]';
export const TOOL_IMAGES_PREFIX = '[Bilder aus Werkzeugergebnis]';

export function isSyntheticUser(m: ChatMessage): boolean {
  const t = typeof m.content === 'string' ? m.content : m.content?.find((p) => p.type === 'text')?.text ?? '';
  return t.startsWith(SUMMARY_PREFIX) || t.startsWith(TOOL_IMAGES_PREFIX);
}

const SUMMARY_PROMPT = `Fasse das bisherige Gespräch zwischen Nutzer und Assistent so zusammen, dass die Arbeit nahtlos fortgesetzt werden kann. Gliedere so:
1. Auftrag des Nutzers (alle Wünsche und Vorgaben, wörtlich wo wichtig)
2. Bisher erledigt (geänderte/erstellte Dateien mit Pfad, wichtige Ergebnisse)
3. Wichtige Erkenntnisse (Dateistruktur, gefundene Inhalte, Zahlen, Entscheidungen)
4. Offene Punkte und nächster Schritt
Schreibe sachlich auf Deutsch, ohne Einleitung.`;

/**
 * Komprimiert den Verlauf: alles vor dem letzten Nutzer-Zug wird durch eine
 * Zusammenfassung ersetzt. Liefert die neue Nachrichtenliste (ohne Systemprompt).
 */
export async function compactMessages(
  model: ModelClient,
  system: string,
  messages: ChatMessage[],
  opts: { profile: ModelProfile; signal?: AbortSignal; instructions?: string; keepUserTurns?: number },
): Promise<ChatMessage[]> {
  let split = splitPointForCompaction(messages, opts.keepUserTurns ?? 1);
  // Wenn ein einzelner Zug zu groß ist, alles zusammenfassen
  if (split === 0) split = messages.length;
  const head = messages.slice(0, split);
  const tail = messages.slice(split);
  if (!head.length) return messages;

  // Werkzeugergebnisse kürzen, damit die Zusammenfassung selbst in den Kontext passt
  const budget = Math.floor(opts.profile.contextWindow * 0.6);
  let transcript = head
    .map((m) => {
      const label = m.role === 'user' ? 'Nutzer' : m.role === 'assistant' ? 'Assistent' : m.role === 'tool' ? 'Werkzeugergebnis' : m.role;
      let t = messageText(m);
      if (m.role === 'tool' && t.length > 2000) t = t.slice(0, 2000) + '\n…(gekürzt)';
      return `## ${label}\n${t}`;
    })
    .join('\n\n');
  const maxChars = budget * (opts.profile.charsPerToken ?? 3.5);
  if (transcript.length > maxChars) transcript = '…(Anfang gekürzt)\n' + transcript.slice(-maxChars);

  const res = await model.chat({
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: `${SUMMARY_PROMPT}${opts.instructions ? `\nZusätzlich: ${opts.instructions}` : ''}\n\n<verlauf>\n${transcript}\n</verlauf>` },
    ],
    thinking: false,
    priority: 'background',
    signal: opts.signal,
  });
  const summary = typeof res.message.content === 'string' ? res.message.content : messageText(res.message);
  const summaryMsg: ChatMessage = { role: 'user', content: `${SUMMARY_PREFIX}\n${summary.trim()}` };
  // Zusammenfassung aus importiertem Verlauf: wie dieser wörtlich anzeigen (nichts Verstecktes)
  if (head.some((m) => m.imported)) summaryMsg.imported = true;
  if (!tail.length) {
    // Der laufende Zug selbst wurde zusammengefasst: direkt weiterarbeiten lassen
    return [{ ...summaryMsg, content: `${summaryMsg.content}\n\nSetze die Arbeit an der unterbrochenen Stelle fort.` }];
  }
  return [summaryMsg, { role: 'assistant', content: 'Verstanden, ich setze die Arbeit auf dieser Grundlage fort.' }, ...tail];
}
