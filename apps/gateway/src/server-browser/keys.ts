/** Tastenereignisse für Input.dispatchKeyEvent */

const CODES: Record<string, number> = { Backspace: 8, Tab: 9, Enter: 13, Shift: 16, Control: 17, Alt: 18, Pause: 19, CapsLock: 20, Escape: 27, ' ': 32, PageUp: 33, PageDown: 34, End: 35, Home: 36, ArrowLeft: 37, ArrowUp: 38, ArrowRight: 39, ArrowDown: 40, Insert: 45, Delete: 46, Meta: 91, ContextMenu: 93 };
for (let i = 1; i <= 12; i++) CODES[`F${i}`] = 111 + i;

export const keyCodeOf = (key: string): number => CODES[key] ?? (/^[a-z0-9]$/i.test(key) ? key.toUpperCase().charCodeAt(0) : 0);

export const MOD = { alt: 1, ctrl: 2, meta: 4, shift: 8 } as const;

export interface KeyInput {
  action: 'down' | 'up';
  key: string;
  code?: string;
  keyCode?: number;
  text?: string;
  modifiers?: number;
}

export type ClipboardOp = 'copy' | 'cut' | 'paste';

/**
 * Würde diese Taste in Chromium die Zwischenablage lesen oder schreiben? Die gibt es nur einmal für alle Nutzer, deshalb
 * gehen solche Tasten nie an den Browser. Chromium richtet sich nach dem Tastencode; `key` und `code` zählen zusätzlich.
 */
export function clipboardKey(k: Pick<KeyInput, 'key' | 'code' | 'keyCode' | 'modifiers'>): ClipboardOp | null {
  const m = k.modifiers ?? 0;
  const vk = k.keyCode || keyCodeOf(k.key);
  const key = k.key.toLowerCase();
  const code = (k.code ?? '').toLowerCase();
  for (const op of ['paste', 'copy', 'cut'] as const) if (key === op || code === op) return op;
  // `code` allein nur bei Tastaturen ohne lateinische Buchstaben, sonst träfe es z. B. auf Dvorak die falsche Taste
  const is = (letter: 'v' | 'c' | 'x') => vk === letter.toUpperCase().charCodeAt(0) || key === letter || (!/^[a-z]$/.test(key) && code === `key${letter}`);
  const insert = vk === CODES.Insert || key === 'insert' || code === 'insert';
  if (m & MOD.shift) {
    if (insert) return 'paste';
    if (vk === CODES.Delete || key === 'delete') return 'cut';
  }
  if (m & (MOD.ctrl | MOD.meta)) {
    if (is('v')) return 'paste';
    if (is('c') || insert) return 'copy';
    if (is('x')) return 'cut';
  }
  return null;
}

export function keyEvent(k: KeyInput): Record<string, unknown> {
  const modifiers = k.modifiers ?? 0;
  const vk = k.keyCode || keyCodeOf(k.key);
  const text = k.action === 'down' ? (k.text ?? (k.key === 'Enter' && !(modifiers & (MOD.ctrl | MOD.meta)) ? '\r' : undefined)) : undefined;
  // Bearbeitungsbefehle führt Chromium bei künstlichen Ereignissen nicht immer von selbst aus
  const commands: string[] = [];
  if (k.action === 'down' && modifiers & MOD.ctrl) {
    const x = k.key.toLowerCase();
    if (x === 'a') commands.push('selectAll');
    if (x === 'z') commands.push(modifiers & MOD.shift ? 'redo' : 'undo');
    if (x === 'y') commands.push('redo');
  }
  return {
    type: k.action === 'down' ? (text ? 'keyDown' : 'rawKeyDown') : 'keyUp',
    key: k.key,
    code: k.code ?? (/^[a-z]$/i.test(k.key) ? `Key${k.key.toUpperCase()}` : /^[0-9]$/.test(k.key) ? `Digit${k.key}` : k.key === ' ' ? 'Space' : k.key),
    windowsVirtualKeyCode: vk,
    nativeVirtualKeyCode: vk,
    modifiers,
    ...(text ? { text, unmodifiedText: text } : {}),
    ...(commands.length ? { commands } : {}),
  };
}
