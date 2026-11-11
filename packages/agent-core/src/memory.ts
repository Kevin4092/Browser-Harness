import type { GatewayClient } from '@bh/model-client';

/** Ein Gedächtniseintrag: eine Tatsache, die der Agent sitzungsübergreifend behält. */
export interface MemoryEntry {
  name: string;
  description: string;
  content: string;
  updated: number;
}

export interface MemoryStore {
  list(): Promise<MemoryEntry[]>;
  save(entry: Omit<MemoryEntry, 'updated'>): Promise<void>;
  delete(name: string): Promise<boolean>;
}

export class InMemoryMemoryStore implements MemoryStore {
  protected entries = new Map<string, MemoryEntry>();
  async list() {
    return [...this.entries.values()].sort((a, b) => a.name.localeCompare(b.name));
  }
  async save(entry: Omit<MemoryEntry, 'updated'>) {
    this.entries.set(entry.name, { ...entry, updated: Date.now() });
  }
  async delete(name: string) {
    return this.entries.delete(name);
  }
}

/** Gedächtnis serverseitig pro Nutzer (Gateway user-data), mit lokalem Zwischenspeicher. */
export class GatewayMemoryStore extends InMemoryMemoryStore {
  private loaded = false;
  constructor(
    private gateway: GatewayClient,
    private key = 'memory',
  ) {
    super();
  }
  private async ensure() {
    if (this.loaded) return;
    const { value } = await this.gateway.getUserData<MemoryEntry[]>(this.key).catch(() => ({ value: null }));
    for (const e of value ?? []) this.entries.set(e.name, e);
    this.loaded = true;
  }
  private async persist() {
    await this.gateway.putUserData(this.key, [...this.entries.values()]);
  }
  override async list() {
    await this.ensure();
    return super.list();
  }
  override async save(entry: Omit<MemoryEntry, 'updated'>) {
    await this.ensure();
    await super.save(entry);
    await this.persist();
  }
  override async delete(name: string) {
    await this.ensure();
    const ok = await super.delete(name);
    if (ok) await this.persist();
    return ok;
  }
}
