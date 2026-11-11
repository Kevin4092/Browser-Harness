/**
 * Einstellungen: lokal in IndexedDB; persönliche Anweisungen und Skills zusätzlich
 * im Gateway (user-data), damit sie auf jedem Rechner gelten. Fällt das Gateway aus,
 * bleibt die lokale Kopie maßgeblich.
 */
import type { OutputStyle, PermissionMode } from '@bh/agent-core';
import type { Skill } from '@bh/model-client';
import type { KV } from './kv';

export type Theme = 'system' | 'light' | 'dark';

export interface Settings {
  theme: Theme;
  defaultMode: PermissionMode;
  outputStyle: OutputStyle;
  /** leer = Standardmodell des Gateways */
  modelId: string;
  personalInstructions: string;
  personalSkills: Skill[];
  sidePanelOpen: boolean;
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  defaultMode: 'ask',
  outputStyle: 'standard',
  modelId: '',
  personalInstructions: '',
  personalSkills: [],
  sidePanelOpen: true,
};

/** Schnittstelle zum Gateway (Ausschnitt von GatewayClient) */
export interface UserDataApi {
  getUserData<T = unknown>(key: string): Promise<{ value: T | null }>;
  putUserData(key: string, value: unknown): Promise<{ ok: true }>;
}

const KEY = 'settings';
const REMOTE_INSTRUCTIONS = 'personal-instructions';
const REMOTE_SKILLS = 'personal-skills';

const MODES: PermissionMode[] = ['plan', 'readonly', 'ask', 'auto'];
const STYLES: OutputStyle[] = ['standard', 'kurz', 'erklaerend'];

/** Unbekannte oder kaputte Werte durch Vorgaben ersetzen */
export function sanitizeSettings(raw: Partial<Settings> | undefined | null): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  if (!['system', 'light', 'dark'].includes(s.theme)) s.theme = 'system';
  if (!MODES.includes(s.defaultMode) || s.defaultMode === 'plan') s.defaultMode = 'ask';
  if (!STYLES.includes(s.outputStyle)) s.outputStyle = 'standard';
  if (typeof s.modelId !== 'string') s.modelId = '';
  if (typeof s.personalInstructions !== 'string') s.personalInstructions = '';
  s.personalSkills = Array.isArray(s.personalSkills)
    ? s.personalSkills
        .filter((k) => k && typeof k.name === 'string' && k.name.trim())
        .map((k) => ({ name: skillName(k.name), description: String(k.description ?? ''), content: String(k.content ?? ''), source: 'personal' as const }))
    : [];
  s.sidePanelOpen = s.sidePanelOpen !== false;
  return s;
}

/** Skill-Namen als Slash-Befehl tauglich machen: „Angebot prüfen“ → „angebot-pruefen“ */
export function skillName(name: string): string {
  return name
    .trim()
    .toLowerCase()
    .replace(/ä/g, 'ae')
    .replace(/ö/g, 'oe')
    .replace(/ü/g, 'ue')
    .replace(/ß/g, 'ss')
    .replace(/[^a-z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
}

export class SettingsStore {
  constructor(
    private kv: KV,
    private remote?: UserDataApi,
  ) {}

  async loadLocal(): Promise<Settings> {
    return sanitizeSettings(await this.kv.get<Partial<Settings>>(KEY));
  }

  /** Lokal laden und mit dem Gateway abgleichen. `remoteOk` = false, wenn das Gateway nicht erreichbar war. */
  async load(): Promise<{ settings: Settings; remoteOk: boolean }> {
    const local = await this.loadLocal();
    if (!this.remote) return { settings: local, remoteOk: false };
    try {
      const [ins, skills] = await Promise.all([
        this.remote.getUserData<string>(REMOTE_INSTRUCTIONS),
        this.remote.getUserData<Skill[]>(REMOTE_SKILLS),
      ]);
      const merged = sanitizeSettings({
        ...local,
        personalInstructions: typeof ins.value === 'string' ? ins.value : local.personalInstructions,
        personalSkills: Array.isArray(skills.value) ? skills.value : local.personalSkills,
      });
      await this.kv.set(KEY, merged);
      return { settings: merged, remoteOk: true };
    } catch {
      return { settings: local, remoteOk: false };
    }
  }

  /** Speichert lokal; Anweisungen/Skills zusätzlich im Gateway. Liefert false, wenn das Gateway nicht erreichbar war. */
  async save(next: Settings, prev?: Settings): Promise<boolean> {
    const s = sanitizeSettings(next);
    await this.kv.set(KEY, s);
    if (!this.remote) return true;
    try {
      const jobs: Promise<unknown>[] = [];
      if (!prev || prev.personalInstructions !== s.personalInstructions) jobs.push(this.remote.putUserData(REMOTE_INSTRUCTIONS, s.personalInstructions));
      if (!prev || JSON.stringify(prev.personalSkills) !== JSON.stringify(s.personalSkills)) jobs.push(this.remote.putUserData(REMOTE_SKILLS, s.personalSkills));
      await Promise.all(jobs);
      return true;
    } catch {
      return false;
    }
  }
}
