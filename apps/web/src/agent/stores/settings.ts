/**
 * Einstellungen: lokal in IndexedDB; persönliche Anweisungen und Skills zusätzlich
 * im Gateway (user-data), damit sie auf jedem Rechner gelten. Fällt das Gateway aus,
 * bleibt die lokale Kopie maßgeblich.
 */
import { DESIGN_NAMES, type DesignName, type OutputStyle, type PermissionMode, type ThinkingMode } from '@bh/agent-core';
import type { AgentDef, CommandDef, OutputStyleDef, PermissionRuleSet, Skill } from '@bh/model-client';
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
  personalCommands: CommandDef[];
  personalAgents: AgentDef[];
  personalStyles: OutputStyleDef[];
  /** Persönliche Berechtigungsregeln (gelten in allen Ordnern) */
  userRules: PermissionRuleSet;
  /** Ordner-Einstellungen, denen der Nutzer vertraut; bleibt auf diesem Rechner */
  trustedFolders: string[];
  thinking: ThinkingMode;
  /** '' = Vorgabe der Firma */
  planModelId: string;
  /** Browser-Benachrichtigung, wenn eine Antwort fertig ist oder eine Rückfrage wartet */
  notifications: boolean;
  /** Sprachmodus: nach dem Diktat automatisch senden und die Antwort vorlesen */
  voiceMode: boolean;
  sidePanelOpen: boolean;
  /** Office-Dateien, an denen gerade gearbeitet wird, von selbst neben dem Chat zeigen */
  liveView: boolean;
  /** Rundgang erledigt oder abgelehnt (ein Wahrheitswert, kein Inhalt) */
  onboardingDone: boolean;
  /** Alte, nicht angeheftete Gespräche nach so vielen Tagen automatisch löschen (0 = nie) */
  sessionRetentionDays: number;
  /** Bevorzugte eingebaute Office-Gestaltung ('' = Automatisch / Firmenvorlage) */
  officeDesign: DesignName | '';
}

export const DEFAULT_SETTINGS: Settings = {
  theme: 'system',
  defaultMode: 'ask',
  outputStyle: 'standard',
  modelId: '',
  personalInstructions: '',
  personalSkills: [],
  personalCommands: [],
  personalAgents: [],
  personalStyles: [],
  userRules: {},
  trustedFolders: [],
  thinking: 'auto',
  planModelId: '',
  notifications: false,
  voiceMode: false,
  sidePanelOpen: true,
  liveView: true,
  onboardingDone: false,
  sessionRetentionDays: 0,
  officeDesign: '',
};

/** Schnittstelle zum Gateway (Ausschnitt von GatewayClient) */
export interface UserDataApi {
  getUserData<T = unknown>(key: string): Promise<{ value: T | null }>;
  putUserData(key: string, value: unknown): Promise<{ ok: true }>;
}

const KEY = 'settings';
const REMOTE_INSTRUCTIONS = 'personal-instructions';
const REMOTE_SKILLS = 'personal-skills';
/** Weitere persönliche Daten im Gateway: Befehle, Agenten, Stile, Regeln */
const REMOTE_EXTRA = 'personal-extensions';
/** Eigener Schlüssel: nur `true`, sobald der Rundgang beantwortet ist. So überschreibt er keine anderen persönlichen Daten. */
const REMOTE_ONBOARDING = 'onboarding';
type Extra = Pick<Settings, 'personalCommands' | 'personalAgents' | 'personalStyles' | 'userRules'>;
const extraOf = (s: Settings): Extra => ({ personalCommands: s.personalCommands, personalAgents: s.personalAgents, personalStyles: s.personalStyles, userRules: s.userRules });

const MODES: PermissionMode[] = ['plan', 'readonly', 'ask', 'auto'];

const named = <T extends { name: string }>(v: unknown, map: (x: T) => T): T[] =>
  Array.isArray(v) ? (v as T[]).filter((k) => k && typeof k.name === 'string' && k.name.trim()).map(map) : [];

const ruleList = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string' && !!x.trim()) : []);

/** Unbekannte oder kaputte Werte durch Vorgaben ersetzen */
export function sanitizeSettings(raw: Partial<Settings> | undefined | null): Settings {
  const s = { ...DEFAULT_SETTINGS, ...(raw ?? {}) };
  if (!['system', 'light', 'dark'].includes(s.theme)) s.theme = 'system';
  if (!MODES.includes(s.defaultMode) || s.defaultMode === 'plan') s.defaultMode = 'ask';
  if (typeof s.outputStyle !== 'string' || !s.outputStyle) s.outputStyle = 'standard';
  s.personalCommands = named<CommandDef>(s.personalCommands, (c) => ({ name: skillName(c.name), description: String(c.description ?? ''), argumentHint: c.argumentHint || undefined, model: c.model || undefined, allowedTools: Array.isArray(c.allowedTools) ? c.allowedTools : undefined, content: String(c.content ?? ''), source: 'personal' }));
  s.personalAgents = named<AgentDef>(s.personalAgents, (a) => ({ name: skillName(a.name), description: String(a.description ?? ''), tools: Array.isArray(a.tools) && a.tools.length ? a.tools : undefined, model: a.model || undefined, prompt: String(a.prompt ?? ''), source: 'personal' }));
  s.personalStyles = named<OutputStyleDef>(s.personalStyles, (x) => ({ name: skillName(x.name), description: String(x.description ?? ''), content: String(x.content ?? ''), source: 'personal' }));
  const r = (s.userRules ?? {}) as PermissionRuleSet;
  s.userRules = { allow: ruleList(r.allow), ask: ruleList(r.ask), deny: ruleList(r.deny) };
  s.trustedFolders = ruleList(s.trustedFolders).slice(-200);
  if (!['auto', 'on', 'off'].includes(s.thinking)) s.thinking = 'auto';
  if (!DESIGN_NAMES.includes(s.officeDesign as DesignName)) s.officeDesign = '';
  if (typeof s.planModelId !== 'string') s.planModelId = '';
  s.notifications = s.notifications === true;
  s.voiceMode = s.voiceMode === true;
  s.liveView = s.liveView !== false;
  if (typeof s.modelId !== 'string') s.modelId = '';
  if (typeof s.personalInstructions !== 'string') s.personalInstructions = '';
  s.personalSkills = Array.isArray(s.personalSkills)
    ? s.personalSkills
        .filter((k) => k && typeof k.name === 'string' && k.name.trim())
        .map((k) => ({ name: skillName(k.name), description: String(k.description ?? ''), content: String(k.content ?? ''), source: 'personal' as const }))
    : [];
  s.sidePanelOpen = s.sidePanelOpen !== false;
  s.onboardingDone = s.onboardingDone === true;
  s.sessionRetentionDays = typeof s.sessionRetentionDays === 'number' && Number.isFinite(s.sessionRetentionDays) && s.sessionRetentionDays > 0 ? Math.min(3650, Math.round(s.sessionRetentionDays)) : 0;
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
      const [ins, skills, extra, onboarding] = await Promise.all([
        this.remote.getUserData<string>(REMOTE_INSTRUCTIONS),
        this.remote.getUserData<Skill[]>(REMOTE_SKILLS),
        this.remote.getUserData<Partial<Extra>>(REMOTE_EXTRA),
        this.remote.getUserData<boolean>(REMOTE_ONBOARDING),
      ]);
      const merged = sanitizeSettings({
        ...local,
        ...(extra.value && typeof extra.value === 'object' ? extra.value : {}),
        personalInstructions: typeof ins.value === 'string' ? ins.value : local.personalInstructions,
        personalSkills: Array.isArray(skills.value) ? skills.value : local.personalSkills,
        // Einmal beantwortet bleibt beantwortet, egal auf welchem Rechner
        onboardingDone: local.onboardingDone || onboarding.value === true,
      });
      await this.kv.set(KEY, merged);
      // War das Gateway beim Beantworten nicht erreichbar, wird es hier nachgeholt
      let remoteOk = true;
      if (merged.onboardingDone && onboarding.value !== true) remoteOk = await this.remote.putUserData(REMOTE_ONBOARDING, true).then(() => true, () => false);
      return { settings: merged, remoteOk };
    } catch {
      return { settings: local, remoteOk: false };
    }
  }

  /** Speichert lokal; Anweisungen, Skills, Erweiterungen und den Rundgang-Merker zusätzlich im Gateway. Liefert false, wenn das Gateway nicht erreichbar war. */
  async save(next: Settings, prev?: Settings): Promise<boolean> {
    const s = sanitizeSettings(next);
    await this.kv.set(KEY, s);
    if (!this.remote) return true;
    try {
      const jobs: Promise<unknown>[] = [];
      if (!prev || prev.personalInstructions !== s.personalInstructions) jobs.push(this.remote.putUserData(REMOTE_INSTRUCTIONS, s.personalInstructions));
      if (!prev || JSON.stringify(prev.personalSkills) !== JSON.stringify(s.personalSkills)) jobs.push(this.remote.putUserData(REMOTE_SKILLS, s.personalSkills));
      if (!prev || JSON.stringify(extraOf(sanitizeSettings(prev))) !== JSON.stringify(extraOf(s))) jobs.push(this.remote.putUserData(REMOTE_EXTRA, extraOf(s)));
      if (s.onboardingDone && !prev?.onboardingDone) jobs.push(this.remote.putUserData(REMOTE_ONBOARDING, true));
      await Promise.all(jobs);
      return true;
    } catch {
      return false;
    }
  }
}
