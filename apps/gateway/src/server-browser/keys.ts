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
