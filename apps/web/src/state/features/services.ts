/** Verwaltung der Modelle und Dienste: Bezeichnungen und Umrechnungen ohne Oberfläche */
import type { ModelSetting, ServiceName, ServiceSetting, Shown } from '@bh/model-client';

export const SERVICES: { name: ServiceName; label: string; use: string; example: string; model?: string }[] = [
  { name: 'embedding', label: 'Embedding', use: 'Suche nach Bedeutung in Wissen und Ordnern', example: 'http://server:8001/v1', model: 'bge-m3' },
  { name: 'search', label: 'Websuche', use: 'SearXNG', example: 'http://server:8080' },
  { name: 'ocr', label: 'Texterkennung', use: 'Gescannte Seiten und Bilder lesen', example: 'http://server:8002/v1', model: 'Qwen2.5-VL-7B-Instruct' },
  { name: 'stt', label: 'Spracheingabe', use: 'Diktieren', example: 'http://server:8000/v1', model: 'whisper-1' },
  { name: 'tts', label: 'Sprachausgabe', use: 'Antworten vorlesen', example: 'http://server:8880/v1', model: 'kokoro' },
  { name: 'images', label: 'Bilder', use: 'Bilder erzeugen', example: 'http://server:8080/v1', model: 'stablediffusion' },
];

export function hostOf(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
}

/** Zweite Zeile eines Eintrags: Modell und Server */
export function whereOf(v: Pick<Shown<ServiceSetting>, 'baseUrl' | 'model'>): string {
  return [v.model, hostOf(v.baseUrl)].filter(Boolean).join(' · ');
}

/** Kennung für ein neues Modell: bleibt später fest, weil Verbrauch und Sitzungen darauf verweisen */
export function modelId(model: string, taken: readonly string[]): string {
  const base =
    (model.split('/').pop() ?? '')
      .toLowerCase()
      .replace(/[^a-z0-9._-]+/g, '-')
      .replace(/^[^a-z0-9]+|-+$/g, '')
      .slice(0, 90) || 'modell';
  let id = base;
  for (let n = 2; taken.includes(id); n++) id = `${base}-${n}`;
  return id;
}

export const NEW_MODEL: ModelSetting = { id: '', label: '', baseUrl: '', model: '', contextWindow: 32_768, maxOutputTokens: 8_192, vision: false, thinking: false, temperature: 0.6 };

/** Zahl aus einem Eingabefeld, auch mit Komma und Tausenderpunkten; NaN bei Unsinn */
export function parseNumber(s: string): number {
  const t = s.trim().replace(/\s/g, '');
  if (!t) return NaN;
  return Number(/^\d{1,3}(\.\d{3})+$/.test(t) ? t.replace(/\./g, '') : t.replace(',', '.'));
}
