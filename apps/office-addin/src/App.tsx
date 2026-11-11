/// <reference types="office-js" />
import { type Agent, type PermissionMode } from '@bh/agent-core';
import { OpenAIClient, profileFor, type ModelClient, type ModelProfile } from '@bh/model-client';
import { ArrowCounterClockwise, EnvelopeSimple, FileDoc, FilePpt, FileXls } from '@phosphor-icons/react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createAssistant } from './agent/create.js';
import { DemoModel } from './agent/demo-model.js';
import { quickActions } from './agent/hostContext.js';
import { type BootState, checkGateway, createHost, gateway, startLogin } from './boot.js';
import { hasOffice } from './office/detect.js';
import { HOST_LABELS, type HostKind } from './office/host.js';
import { Chat } from './ui/Chat.js';
import { Composer } from './ui/Composer.js';
import { DemoDocument } from './ui/DemoDocument.js';
import { PermissionPanel, QuestionPanel, TodoPanel } from './ui/Panels.js';
import { ChatStore, useChat } from './ui/store.js';

const HOST_ICONS: Record<HostKind, typeof FileDoc> = { word: FileDoc, excel: FileXls, powerpoint: FilePpt, outlook: EnvelopeSimple };
const SUBTITLE: Record<HostKind, string> = { word: 'Word-Dokument', excel: 'Excel-Arbeitsmappe', powerpoint: 'PowerPoint-Präsentation', outlook: 'Outlook' };

function savedModel(): string | null {
  try {
    return localStorage.getItem('bh-office-model');
  } catch {
    return null;
  }
}

export function App() {
  const host = useMemo(createHost, []);
  const store = useMemo(() => new ChatStore(), []);
  const chat = useChat(store);
  const [boot, setBoot] = useState<BootState>({ status: 'loading' });
  const [offlineDemo, setOfflineDemo] = useState(false);
  const [docName, setDocName] = useState('');
  const [agent, setAgent] = useState<Agent | null>(null);
  const [mode, setMode] = useState<PermissionMode>('ask');
  const [modelId, setModelId] = useState('');
  const [sessionKey, setSessionKey] = useState(0);
  const [docVersion, setDocVersion] = useState(0);
  const [showDoc, setShowDoc] = useState(false);
  const agentRef = useRef<Agent | null>(null);

  const config = boot.status === 'ready' ? boot.config : null;
  const useDemoModel = offlineDemo || boot.status === 'offline' ? host.demo : false;
  const mailMode = host.mail?.mode();

  const reboot = useCallback(async () => {
    setBoot({ status: 'loading' });
    setBoot(await checkGateway());
  }, []);
  useEffect(() => void reboot(), [reboot]);

  // Outlook: bei Wechsel der E-Mail (angeheftete Seitenleiste) neu beginnen
  useEffect(() => {
    if (host.kind !== 'outlook' || host.demo || !hasOffice()) return;
    const onChange = () => {
      store.reset();
      setSessionKey((k) => k + 1);
    };
    Office.context.mailbox?.addHandlerAsync?.(Office.EventType.ItemChanged, onChange);
    return () => void Office.context.mailbox?.removeHandlerAsync?.(Office.EventType.ItemChanged, onChange);
  }, [host, store]);

  // Modell wählen, sobald die Konfiguration da ist
  useEffect(() => {
    if (config && !modelId) {
      const wanted = savedModel();
      setModelId(config.models.find((m) => m.id === wanted)?.id ?? config.defaultModel);
    }
  }, [config, modelId]);

  const profile: ModelProfile = useMemo(() => {
    const entry = config?.models.find((m) => m.id === modelId);
    return entry?.profile ?? profileFor(modelId || 'testmodell');
  }, [config, modelId]);

  const makeModel = useCallback(
    (p: ModelProfile): ModelClient => (useDemoModel || !config ? new DemoModel(host.kind) : new OpenAIClient({ baseUrl: '/v1', model: p.id, profile: p, credentials: 'include' })),
    [config, host.kind, useDemoModel],
  );

  const ready = (boot.status === 'ready' && !!modelId) || ((offlineDemo || boot.status === 'offline') && host.demo);

  // Agent für dieses Dokument bauen
  useEffect(() => {
    if (!ready) return;
    let cancelled = false;
    (async () => {
      const name = await host.documentName().catch(() => '');
      const a = await createAssistant({
        host,
        docName: name,
        model: makeModel(profile),
        profile,
        gateway: config ? gateway : undefined,
        config: config ?? undefined,
        mode: 'ask',
        callbacks: {
          requestPermission: (req) => store.requestPermission(req),
          askUser: (q, signal) => store.askUser(q, signal),
          approvePlan: async () => ({ approved: true, mode: 'ask' }),
        },
        onEvent: (e) => {
          store.handleEvent(e);
          if (e.type === 'tool_end' || e.type === 'done') setDocVersion((v) => v + 1);
        },
      });
      if (cancelled) return;
      agentRef.current = a;
      setDocName(name);
      setMode('ask');
      setAgent(a);
    })();
    return () => {
      cancelled = true;
    };
    // Modellwechsel setzt die Sitzung nicht zurück (siehe unten)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sessionKey, host, store]);

  const onModel = (id: string) => {
    setModelId(id);
    try {
      localStorage.setItem('bh-office-model', id);
    } catch {
      /* ohne Speicher weiterarbeiten */
    }
    const entry = config?.models.find((m) => m.id === id);
    const p = entry?.profile ?? profileFor(id);
    agentRef.current?.setModel(makeModel(p), p);
  };

  const send = (text: string) => {
    if (!agent) return;
    store.addUser(text);
    void agent.send(text);
  };

  const stop = () => {
    const p = store.getSnapshot().pending;
    agent?.abort();
    if (p?.type === 'permission') p.resolve({ decision: 'deny' });
    if (p?.type === 'question') p.resolve(p.questions.map(() => []));
  };

  const newSession = () => {
    stop();
    store.reset();
    setSessionKey((k) => k + 1);
  };

  const login = async () => {
    if (await startLogin()) await reboot();
  };

  const Icon = HOST_ICONS[host.kind];
  const actions = quickActions(host.kind, mailMode);
  const models = config?.models.map((m) => ({ id: m.id, label: m.label })) ?? [];

  const header = (
    <header className="head">
      <span className="head-icon">
        <Icon size={28} weight="duotone" />
      </span>
      <div className="head-text">
        <div className="head-title" title={docName}>{docName || HOST_LABELS[host.kind]}</div>
        <div className="head-sub">{SUBTITLE[host.kind]}</div>
      </div>
      <button className="icon-btn" onClick={newSession} title="Neue Sitzung" aria-label="Neue Sitzung" disabled={!agent}>
        <ArrowCounterClockwise size={20} weight="bold" />
      </button>
    </header>
  );

  if (boot.status === 'loading') {
    return (
      <div className="app">
        {header}
        <div className="center"><p>Verbinde mit dem Firmenserver …</p></div>
      </div>
    );
  }

  if (!ready) {
    return (
      <div className="app">
        {header}
        <div className="center">
          {boot.status === 'login' ? (
            <>
              <h1 className="hello">Bitte melde dich an</h1>
              <p>Der Assistent nutzt das Modell deiner Firma. Dafür brauchst du dein Firmenkonto.</p>
              <button className="btn btn-primary" onClick={login}>Anmelden</button>
              {host.demo && <button className="btn btn-quiet" onClick={() => setOfflineDemo(true)}>Demo ohne Anmeldung ausprobieren</button>}
            </>
          ) : (
            <>
              <h1 className="hello">Server nicht erreichbar</h1>
              <p>{boot.status === 'offline' ? boot.message : 'Unbekannter Fehler.'}</p>
              <button className="btn btn-primary" onClick={reboot}>Erneut versuchen</button>
            </>
          )}
        </div>
      </div>
    );
  }

  const pending = chat.pending;
  return (
    <div className="app">
      {header}
      {host.demo && (
        <div className="banner">
          Demo-Modus: simuliertes {SUBTITLE[host.kind]} (kein Office erkannt){useDemoModel && ', ohne Sprachmodell'}.{' '}
          <button onClick={() => setShowDoc(!showDoc)}>{showDoc ? 'Dokument ausblenden' : 'Dokument zeigen'}</button>
          <span className="sep">·</span>
          {(['word', 'excel', 'powerpoint', 'outlook'] as HostKind[]).filter((k) => k !== host.kind).map((k, i) => (
            <span key={k}>
              {i > 0 && <span className="sep">·</span>}
              <a href={`?host=${k}`}>{HOST_LABELS[k]}</a>
            </span>
          ))}
        </div>
      )}
      {host.demo && showDoc && <DemoDocument host={host} version={docVersion} />}
      <TodoPanel todos={chat.todos} />
      <Chat
        items={chat.items}
        running={chat.running}
        status={chat.status}
        onLogin={login}
        empty={
          <>
            <h1 className="hello">{host.kind === 'outlook' ? 'Wobei soll ich helfen?' : 'Woran arbeiten wir?'}</h1>
            <p className="hello-sub">
              {host.kind === 'outlook' ? 'Ich lese die geöffnete E-Mail. Gesendet wird nie etwas ohne dich.' : 'Ich arbeite direkt im geöffneten Dokument und frage vor jeder Änderung nach.'}
            </p>
            <div className="tiles">
              {actions.map((a) => (
                <button key={a.label} className="tile" onClick={() => send(a.prompt)} disabled={!agent}>
                  <span className="tile-label">{a.label}</span>
                </button>
              ))}
            </div>
          </>
        }
      />
      {pending?.type === 'permission' ? (
        <PermissionPanel req={pending.req} docName={docName || HOST_LABELS[host.kind]} kind={host.kind} onDecide={pending.resolve} />
      ) : pending?.type === 'question' ? (
        <QuestionPanel questions={pending.questions} onAnswer={pending.resolve} />
      ) : (
        <div className="dock">
          <Composer
            running={chat.running}
            disabled={!agent}
            mode={mode}
            onMode={(m) => {
              setMode(m);
              agent?.setMode(m);
            }}
            models={models}
            modelId={modelId}
            onModel={onModel}
            onSend={send}
            onStop={stop}
            placeholder={host.kind === 'outlook' ? 'Frag mich etwas zur E-Mail …' : 'Was soll ich tun?'}
          />
        </div>
      )}
    </div>
  );
}
