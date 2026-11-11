import type { GatewayUser } from '@bh/model-client';
import type { ResolvedConfig } from './config.js';
import type { Db } from './db.js';
import type { Metrics } from './metrics.js';
import type { PriorityLimiter } from './queue.js';
import type { FetchPolicy, PageResponse } from './netguard.js';

export type AppEnv = { Variables: { user: GatewayUser | null } };

export interface Ctx {
  config: ResolvedConfig;
  db: Db;
  limiter: PriorityLimiter;
  metrics: Metrics;
  /** Ausgehende HTTP-Aufrufe (Modell, OIDC, SearXNG, OCR, MCP …); in Tests ersetzbar */
  fetch: typeof fetch;
  /** Abruf öffentlicher Webseiten (SSRF-geschützt); in Tests ersetzbar */
  fetchPage: (url: string, policy: FetchPolicy) => Promise<PageResponse>;
}

export function errorBody(message: string, type = 'gateway_error', code?: string) {
  return { error: { message, type, ...(code ? { code } : {}) } };
}
