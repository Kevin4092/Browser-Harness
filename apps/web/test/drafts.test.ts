import { beforeEach, describe, expect, it } from 'vitest';
import { clearDraft, loadDraft, saveDraft } from '../src/state/features/drafts';

class MemoryStorage implements Storage {
  private map = new Map<string, string>();
  get length() {
    return this.map.size;
  }
  clear() {
    this.map.clear();
  }
  getItem(key: string) {
    return this.map.get(key) ?? null;
  }
  key(index: number) {
    return [...this.map.keys()][index] ?? null;
  }
  removeItem(key: string) {
    this.map.delete(key);
  }
  setItem(key: string, value: string) {
    this.map.set(key, value);
  }
}

describe('Entwürfe je Sitzung', () => {
  beforeEach(() => {
    const store = new MemoryStorage();
    Object.defineProperty(globalThis, 'localStorage', { value: store, configurable: true, writable: true });
    clearDraft('s1');
    clearDraft('s2');
    clearDraft('tmp1');
  });

  it('trennt Entwürfe sauber nach Sitzung und behält sie nach Neuladen', () => {
    saveDraft('s1', 'Entwurf für Sitzung 1');
    saveDraft('s2', 'Entwurf für Sitzung 2');

    expect(loadDraft('s1')).toBe('Entwurf für Sitzung 1');
    expect(loadDraft('s2')).toBe('Entwurf für Sitzung 2');
    expect(localStorage.getItem('bh.drafts.v1')).toContain('Entwurf für Sitzung 1');

    clearDraft('s1');
    expect(loadDraft('s1')).toBe('');
    expect(loadDraft('s2')).toBe('Entwurf für Sitzung 2');
  });

  it('schreibt Entwürfe aus temporären Chats niemals in localStorage', () => {
    saveDraft('tmp1', 'Vertraulicher Entwurf', true);
    expect(loadDraft('tmp1', true)).toBe('Vertraulicher Entwurf');
    expect(localStorage.getItem('bh.drafts.v1')).toBeNull();

    clearDraft('tmp1');
    expect(loadDraft('tmp1', true)).toBe('');
  });

  it('begrenzt die gespeicherte Anzahl auf höchstens 25 Sitzungen', () => {
    for (let i = 1; i <= 30; i++) {
      saveDraft(`sess-${i}`, `Text ${i}`);
    }
    const raw = JSON.parse(localStorage.getItem('bh.drafts.v1') ?? '{}');
    expect(Object.keys(raw).length).toBeLessThanOrEqual(25);
    expect(loadDraft('sess-30')).toBe('Text 30');
  });
});
