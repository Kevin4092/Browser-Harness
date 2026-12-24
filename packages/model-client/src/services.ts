/** Modelle und Dienste in der Verwaltung (/api/admin/services). Schlüssel gehen nur hin, nie zurück. */

export const SERVICE_NAMES = ['embedding', 'search', 'ocr', 'stt', 'tts', 'images'] as const;
export type ServiceName = (typeof SERVICE_NAMES)[number];
export type ServiceSection = ServiceName | 'models' | 'mcp';

/** Woher ein Bereich gerade kommt: Konfigurationsdatei oder Verwaltung (geht vor) */
export type ServiceSource = 'file' | 'ui';

export interface ModelSetting {
  id: string;
  label: string;
  baseUrl: string;
  /** Name beim Modellserver */
  model: string;
  contextWindow: number;
  maxOutputTokens: number;
  vision: boolean;
  thinking: boolean;
  temperature: number;
  topP?: number;
  textToolCalls?: boolean;
  /** Gruppen oder Abteilungen, die dieses Modell nutzen dürfen; leer = alle */
  allowedGroups?: string[];
}

export interface ServiceSetting {
  baseUrl: string;
  /** Fehlt bei der Websuche */
  model?: string;
  /** Sprachausgabe */
  voice?: string;
  /** Bilder, z. B. 1024x1024 */
  size?: string;
  /** OCR: Vision-Modell oder eigener Dienst */
  adapter?: 'openai-vision' | 'http';
}

export interface McpSetting {
  name: string;
  description: string;
  url: string;
}

/** apiKey: weglassen = behalten, leer = entfernen */
export type WithKey<T> = T & { apiKey?: string };
export type McpInput = WithKey<McpSetting> & { /** bisheriger Name, wenn er sich ändert */ was?: string };
export type Shown<T> = T & { hasKey: boolean };

export interface ServicesView {
  /** false: Änderungen sind in der Konfigurationsdatei abgeschaltet (editServices) */
  editable: boolean;
  models: {
    source: ServiceSource;
    list: Shown<ModelSetting>[];
    /** Aus Plugins, hier nicht änderbar */
    plugins: { id: string; label: string }[];
    defaultModel: string;
    smallModel?: string;
    planModel?: string;
    testModel: boolean;
  };
  services: Record<ServiceName, { source: ServiceSource; value: Shown<ServiceSetting> | null }>;
  mcp: { source: ServiceSource; list: Shown<McpSetting>[] };
  /** Wissenseinträge mit berechneten Vektoren; null ohne Embedding-Modell */
  vectors: { done: number; total: number } | null;
}

export interface ModelsInput {
  list: WithKey<ModelSetting>[];
  defaultModel?: string;
  smallModel?: string;
  planModel?: string;
  testModel: boolean;
}

export interface ServiceTest {
  ok: boolean;
  message: string;
}

/** Modelle, die ein Server unter /models anbietet */
export interface ModelDiscovery {
  /** Berichtigte Adresse, z. B. mit ergänztem /v1 */
  baseUrl: string;
  models: { id: string; contextWindow?: number }[];
}
