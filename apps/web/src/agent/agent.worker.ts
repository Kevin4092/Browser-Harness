/// <reference lib="webworker" />
/**
 * Web Worker des Agenten: Dateisystem, Werkzeuge, Dokumentdienst, Python, Shell und Gateway
 * laufen hier, damit die Oberfläche flüssig bleibt. Kommunikation über RpcPeer.
 */
import { GatewayClient } from '@bh/model-client';
import { createDocumentService } from '@bh/documents';
import { createBrowserPythonService, createShellService } from '@bh/sandbox';
import { type HostApi, USER_CHANNEL, type WorkerApi, type WorkerEvent } from './protocol';
import { RpcPeer, type RpcEndpoint } from './rpc';
import { AgentRuntime } from './runtime';
import { createCheckpointStore } from './stores/checkpoints';
import { DB, openKV, userStorage } from './stores/kv';
import { SessionStore } from './stores/sessions';

const scope = self as unknown as DedicatedWorkerGlobalScope;
const endpoint: RpcEndpoint = {
  postMessage: (m, t) => scope.postMessage(m, t ?? []),
  addEventListener: (type, l) => scope.addEventListener(type, l),
  removeEventListener: (type, l) => scope.removeEventListener(type, l),
};

const peer = new RpcPeer<WorkerApi, HostApi, WorkerEvent, never>(endpoint);
const gateway = new GatewayClient();
gateway.onUserChanged = () => {
  const tabs = new BroadcastChannel(USER_CHANNEL);
  tabs.postMessage('');
  tabs.close();
};
let runtime: AgentRuntime | null = null;

function rt(): AgentRuntime {
  if (!runtime) throw new Error('Der Agent ist noch nicht gestartet.');
  return runtime;
}

peer.handle({
  async init(args) {
    gateway.setUser(args.config.user.id);
    const documents = createDocumentService({ pdfWorkerSrc: args.pdfWorkerSrc });
    let python;
    try {
      python = createBrowserPythonService({ indexURL: args.pyodideURL });
    } catch {
      python = undefined;
    }
    const shell = createShellService({ python });
    const storage = await userStorage(args.config.user.id);
    runtime = new AgentRuntime({
      gateway,
      sessions: new SessionStore(openKV(storage.db(DB.sessions))),
      textCacheKV: openKV(storage.db(DB.textCache)),
      vectorsKV: openKV(storage.db(DB.vectors)),
      checkpoints: (id) => createCheckpointStore(id, storage.folder) as ReturnType<typeof createCheckpointStore> & { destroy?(): Promise<void> },
      documents,
      python,
      shell,
      host: {
        requestPermission: (req, signal) => peer.call('requestPermission', req, { signal }),
        askUser: (questions, signal) => peer.call('askUser', { questions }, { signal }),
        approvePlan: (plan, signal) => peer.call('approvePlan', { plan }, { signal }),
        approveResearch: (req, signal) => peer.call('approveResearch', req, { signal }),
        trustWorkspace: (req, signal) => peer.call('trustWorkspace', req, { signal }),
      },
      drawSvg: (svg, { signal, ...opts }) => peer.call('drawSvg', { svg, ...opts }, { signal }),
      office: { flush: (close) => peer.call('officeFlush', { close }), run: (a) => peer.call('officeRun', a), showSlide: (a) => peer.call('officeShowSlide', a) },
      emit: (e) => peer.emit(e),
    });
    return runtime.init(args);
  },
  configure: (s) => rt().configure(s),
  mountFolder: (a) => rt().mountFolder(a),
  unmountFolder: async (a) => rt().unmountFolder(a.id),
  listDir: (a) => rt().listDir(a.path),
  listFiles: (a) => rt().listFiles(a.limit),
  // display kommt aus app.submit nur, wenn Anhänge oder Ressourcen angehängt sind: Hooks sehen dann den getippten Text
  send: (a) => rt().send(a.input, { ...(a.display ? { display: a.display, hookPrompt: a.display } : {}), ...(a.unattended ? { unattended: true } : {}) }),
  steer: (a) => rt().steer(a.input, a.display),
  runCommand: (a) => rt().runCommand(a.name, a.args),
  setThinking: (a) => rt().setThinking(a.mode),
  contextBreakdown: () => rt().contextBreakdown(),
  exportMarkdown: (a) => rt().exportMarkdown(a.id),
  fork: (a) => rt().fork(a.turn),
  review: () => rt().review(),
  quickMemory: (a) => rt().quickMemory(a.text),
  overview: () => rt().overview(),
  editRule: (a) => rt().editRule(a.scope, a.kind, a.rule, a.remove),
  jobStop: (a) => rt().jobStop(a.id),
  jobFinish: (a) => rt().jobFinish(a.id),
  research: (a) => rt().research(a.args),
  readMcpResource: (a) => rt().readMcpResource(a.server, a.uri),
  abort: () => rt().abort(),
  setMode: (a) => rt().setMode(a.mode),
  setModel: (a) => rt().setModel(a.modelId),
  newSession: (a) => rt().newSession(a.mode, a.temporary, a.assistantId),
  regenerate: (a) => rt().regenerate(a.turn, a.revertFiles),
  editAndResend: (a) => rt().editAndResend(a.turn, a.text, a.revertFiles),
  switchVersion: (a) => rt().switchVersion(a.turn, a.n),
  setAssistant: (a) => rt().setAssistant(a.id),
  setTemporary: (a) => rt().setTemporary(a.temporary),
  updateSessionMeta: (a) => rt().updateSessionMeta(a.id, a),
  sessionFolders: () => rt().listSessionFolders(),
  saveSessionFolder: (a) => rt().saveSessionFolder(a),
  deleteSessionFolder: (a) => rt().deleteSessionFolder(a.id),
  searchSessions: (a) => rt().searchSessions(a.query),
  loadSession: (a) => rt().loadSession(a.id),
  deleteSession: (a) => rt().deleteSession(a.id),
  pruneSessions: (a) => rt().pruneSessions(a.days),
  renameSession: (a) => rt().renameSession(a.id, a.title),
  listSessions: () => rt().listSessions(),
  rewindPreview: (a) => rt().rewindPreview(a.turn),
  rewind: (a) => rt().rewind(a.turn, a.files, a.conversation),
  compact: (a) => rt().compact(a.instructions),
  sessionChanges: (a) => rt().sessionChanges(a?.full ?? true),
  preview: (a) => rt().preview(a.path),
  previewPdfPages: (a) => rt().previewPdfPages(a.path, a.from, a.to),
  extractText: (a) => rt().extractText(a.path),
  async readFile(a, ctx) {
    const bytes = await rt().readFile(a.path);
    const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
    ctx.transfer(buf);
    return buf;
  },
  saveFile: (a) => rt().saveFile(a.path, new Uint8Array(a.data)),
  async exportPdf(a, ctx) {
    const bytes = await rt().exportPdf(a.path);
    const buf = bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength ? (bytes.buffer as ArrayBuffer) : (bytes.slice().buffer as ArrayBuffer);
    ctx.transfer(buf);
    return buf;
  },
  buildIndex: () => rt().buildIndex(),
  memoryList: () => rt().memoryList(),
  memorySave: (a) => rt().memorySave(a),
  memoryDelete: (a) => rt().memoryDelete(a.name),
  extractUpload: (a) => rt().extractUpload(a),
  readKnowledgeFile: (a, ctx) => rt().readKnowledgeFile(a, ctx.signal),
  async renderDocument(a, ctx) {
    const buf = await rt().renderDocument(a);
    ctx.transfer(buf);
    return buf;
  },
  exportSession: (a) => rt().exportSession(a.id, a.withSteps),
  importSession: (a) => rt().importSession(a.json),
  officeOpen: (a) => rt().office!.open(a.path, a.dark),
  officeSave: (a) => rt().office!.save(a.path, a),
  officeClose: (a) => rt().office!.close(a.path, a.id),
  officeCheck: () => rt().office!.check(),
});
