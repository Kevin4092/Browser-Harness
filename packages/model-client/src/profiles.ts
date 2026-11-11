import type { ModelProfile } from './types.js';

/**
 * Bekannte Modellprofile. Das Gateway kann eigene Profile ausliefern;
 * diese hier sind die Vorgaben, falls es keine liefert.
 */
export const PROFILES: Record<string, ModelProfile> = {
  'qwen4': {
    id: 'qwen4',
    label: 'Qwen 4',
    contextWindow: 262_144,
    maxOutputTokens: 16_384,
    vision: true,
    temperature: 0.6,
    topP: 0.95,
    thinking: true,
    charsPerToken: 3.3,
  },
  'qwen3.8-flash-next': {
    id: 'qwen3.8-flash-next',
    label: 'Qwen 3.8 Flash Next (Vorschau)',
    contextWindow: 262_144,
    maxOutputTokens: 16_384,
    vision: true,
    temperature: 0.6,
    topP: 0.95,
    thinking: true,
    charsPerToken: 3.3,
  },
  'qwen3.8-27b': {
    id: 'qwen3.8-27b',
    label: 'Qwen 3.8 27B (lokal)',
    contextWindow: 32_768,
    maxOutputTokens: 8_192,
    vision: false,
    temperature: 0.7,
    topP: 0.8,
    thinking: false,
    charsPerToken: 3.3,
  },
  'qwen3-coder': {
    id: 'qwen3-coder',
    label: 'Qwen3 Coder',
    contextWindow: 262_144,
    maxOutputTokens: 16_384,
    vision: false,
    temperature: 0.7,
    topP: 0.8,
    thinking: false,
    charsPerToken: 3.3,
  },
  'testmodell': {
    id: 'testmodell',
    label: 'Testmodell (ohne KI)',
    contextWindow: 32_768,
    maxOutputTokens: 4_096,
    vision: false,
    temperature: 0,
    thinking: false,
    charsPerToken: 3.5,
  },
};

export const FALLBACK_PROFILE: ModelProfile = {
  id: 'unbekannt',
  label: 'Unbekanntes Modell',
  contextWindow: 32_768,
  maxOutputTokens: 4_096,
  vision: false,
  temperature: 0.6,
  thinking: false,
  charsPerToken: 3.5,
};

export function profileFor(id: string, overrides?: Partial<ModelProfile>): ModelProfile {
  const base = PROFILES[id] ?? Object.values(PROFILES).find((p) => id.toLowerCase().includes(p.id)) ?? { ...FALLBACK_PROFILE, id, label: id };
  return { ...base, ...overrides, id };
}

/** Grobe Token-Schätzung (für Kontextverwaltung, nicht für Abrechnung). */
export function estimateTokens(text: string, profile?: Pick<ModelProfile, 'charsPerToken'>): number {
  return Math.ceil(text.length / (profile?.charsPerToken ?? 3.5));
}
