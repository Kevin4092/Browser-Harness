import { describe, expect, it } from 'vitest';
import { lockNetwork } from '../src/lock-network.js';

describe('Python ohne Netz', () => {
  it('lässt nur das Nachladen der Pyodide-Dateien zu', async () => {
    const seen: string[] = [];
    const proto = { fetch: async (u: string) => (seen.push(u), 'ok'), XMLHttpRequest: class {} };
    const scope = Object.assign(Object.create(proto), { WebSocket: class {}, Worker: class {} });
    lockNetwork(scope, 'http://app/pyodide/');
    await expect(scope.fetch('http://app/pyodide/a.wasm')).resolves.toBe('ok');
    for (const u of ['http://app/api/browser/agent/act', 'http://app/pyodide/../api/me', 'https://boese.example/']) await expect(scope.fetch(u), u).rejects.toThrow(/Netzzugriff/);
    await expect(scope.fetch('http://app/pyodide/a', { method: 'POST' })).rejects.toThrow();
    // Auch nicht über den Prototyp oder durch Überschreiben
    await expect(Object.getPrototypeOf(scope).fetch('http://app/api/me')).rejects.toThrow();
    expect(() => {
      'use strict';
      (scope as any).fetch = proto.fetch;
    }).toThrow();
    for (const n of ['XMLHttpRequest', 'WebSocket', 'Worker']) expect((scope as any)[n], n).toBeUndefined();
    expect(Object.getPrototypeOf(scope).XMLHttpRequest).toBeUndefined();
    expect(seen).toEqual(['http://app/pyodide/a.wasm']);
  });
});
