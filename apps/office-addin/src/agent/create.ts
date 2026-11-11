import {
  Agent,
  type AgentEvent,
  gatewaySkillSource,
  GatewayMemoryStore,
  type HostCallbacks,
  InMemoryMemoryStore,
  type PermissionMode,
  SkillRegistry,
  type Tool,
} from '@bh/agent-core';
import { MemoryFs } from '@bh/fs';
import type { GatewayClient, GatewayConfig, ModelClient, ModelProfile } from '@bh/model-client';
import { createDefaultTools } from '@bh/tools';
import type { OfficeHost } from '../office/host.js';
import { createHostTools } from '../tools/index.js';
import { buildHostContext } from './hostContext.js';

/** Werkzeuge aus dem Standardsatz, die im Aufgabenbereich Sinn ergeben (keine Dateien, keine Shell) */
const DEFAULT_TOOL_NAMES = new Set(['Todo', 'Ask', 'Skill', 'Memory', 'WebSearch', 'WebFetch', 'KnowledgeSearch', 'KnowledgeRead', 'KnowledgeSave', 'Task']);

export interface CreateAssistantOptions {
  host: OfficeHost;
  docName: string;
  model: ModelClient;
  profile: ModelProfile;
  callbacks: HostCallbacks;
  gateway?: GatewayClient;
  config?: GatewayConfig;
  mode?: PermissionMode;
  onEvent?: (e: AgentEvent) => void;
}

export function createAssistantTools(host: OfficeHost, docName: string, features?: Partial<GatewayConfig['features']>): Tool[] {
  const defaults = createDefaultTools({
    webSearch: features?.webSearch ?? false,
    webFetch: features?.webFetch ?? false,
    knowledge: features?.knowledge ?? false,
    semanticSearch: false,
    memory: true,
    skills: true,
  }).filter((t) => DEFAULT_TOOL_NAMES.has(t.name));
  return [...createHostTools(host, docName), ...defaults];
}

/** Baut den Agenten für das geöffnete Dokument bzw. die geöffnete E-Mail. */
export async function createAssistant(opts: CreateAssistantOptions): Promise<Agent> {
  const { host, gateway, config } = opts;
  const skills = new SkillRegistry(gateway && config ? [gatewaySkillSource(gateway, config.skills)] : []);
  await skills.refresh();

  let knowledgeBases: { id: string; name: string; description: string; myRole: string }[] | undefined;
  if (gateway && config?.features.knowledge) {
    knowledgeBases = (await gateway.knowledgeBases().catch(() => ({ bases: [] }))).bases.map((b) => ({ id: b.id, name: b.name, description: b.description, myRole: b.myRole }));
  }

  const agent = new Agent({
    model: opts.model,
    profile: opts.profile,
    // Notizbereich: kein Ordner, nur ein flüchtiger Speicher ohne Dateiwerkzeuge
    fs: new MemoryFs('Notizen'),
    tools: createAssistantTools(host, opts.docName, config?.features),
    services: gateway ? { gateway } : {},
    host: opts.callbacks,
    skills,
    memory: gateway ? new GatewayMemoryStore(gateway) : new InMemoryMemoryStore(),
    context: {
      company: config?.instructions.company,
      department: config?.instructions.department,
      user: config ? { name: config.user.name, department: config.user.department } : undefined,
      hostContext: buildHostContext(host.kind, opts.docName, { mailMode: host.mail?.mode() }),
      knowledgeBases,
    },
    onEvent: opts.onEvent,
  });
  agent.setMode(opts.mode ?? 'ask');
  return agent;
}
