/** Verwaltung: Modelle, Dienste und MCP-Server eintragen und testen. Gespeichert wird je Eintrag, es gilt sofort. */
import type { McpInput, McpSetting, ModelDiscovery, ModelSetting, ModelsInput, ServiceName, ServiceSection, ServiceSetting, ServicesView, ServiceTest, Shown, WithKey } from '@bh/model-client';
import { ArrowsClockwise, Check, Plus, WarningCircle } from '@phosphor-icons/react';
import { useEffect, useState, type ReactNode } from 'react';
import { app } from '../state/app';
import { hostOf, modelId, NEW_MODEL, parseNumber, SERVICES, whereOf } from '../state/features/services';
import { Dialog } from '../ui/Dialog';
import { useAsync } from '../ui/hooks';
import { adminApi } from './admin-api';

const BASE = '/api/admin/services';

type Open = { type: 'model'; model?: Shown<ModelSetting> } | { type: 'service'; name: ServiceName } | { type: 'mcp'; server?: Shown<McpSetting> };

const asInput = (m: ServicesView['models']): ModelsInput => ({
  list: m.list.map(({ hasKey: _, ...x }) => x),
  defaultModel: m.defaultModel,
  smallModel: m.smallModel,
  planModel: m.planModel,
  testModel: m.testModel,
});

export function ServicesAdmin() {
  const loaded = useAsync(() => adminApi<ServicesView>('GET', BASE), []);
  const [view, setView] = useState<ServicesView>();
  const [open, setOpen] = useState<Open | null>(null);
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string>();

  useEffect(() => {
    if (loaded.data) setView(loaded.data);
  }, [loaded.data]);

  // Solange Vektoren berechnet werden, den Stand nachführen
  const busy = !!view?.vectors && view.vectors.done < view.vectors.total;
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void adminApi<ServicesView>('GET', BASE).then((v) => setView((old) => old && { ...old, vectors: v.vectors }), () => undefined), 3000);
    return () => clearInterval(t);
  }, [busy]);

  /** Wirft bei Fehlern, damit der Dialog sie bei der Eingabe zeigt */
  const send = async (method: string, path: string, body?: unknown) => {
    setView(await adminApi<ServicesView>(method, `${BASE}${path}`, body));
    setChanged(true);
    setError(undefined);
    await app.reloadConfig().catch(() => undefined);
  };
  const quick = (method: string, path: string, body?: unknown) => void send(method, path, body).catch((e: Error) => setError(e.message));

  if (!view) return loaded.error ? <p className="error-text">{loaded.error}</p> : <p className="quiet">Wird geladen …</p>;

  const { models, services, mcp, vectors, editable } = view;
  const all = [...models.list.map((m) => ({ id: m.id, label: m.label })), ...models.plugins, ...(models.testModel || !models.list.length ? [{ id: 'testmodell', label: 'Testmodell (ohne KI)' }] : [])];
  const saveModels = (patch: Partial<ModelsInput>) => send('PUT', '/models', { ...asInput(models), ...patch });
  const quickModels = (patch: Partial<ModelsInput>) => void saveModels(patch).catch((e: Error) => setError(e.message));
  const close = () => setOpen(null);

  return (
    <>
      {!editable && <p className="warning-text">Auf diesem Server gilt nur die Konfigurationsdatei. Hier kannst du die Werte ansehen.</p>}
      {changed && (
        <p className="service-saved" role="status">
          Gespeichert. Offene Fenster übernehmen es beim nächsten Laden.
          <button type="button" className="btn" onClick={() => location.reload()}>
            <ArrowsClockwise size={16} aria-hidden /> Neu laden
          </button>
        </p>
      )}
      {error && <p className="error-text">{error}</p>}

      <section className="settings-section" aria-labelledby="modelle-h">
        <SectionHead id="modelle-h" title="Modelle" source={models.list.length || models.source === 'ui' ? models.source : undefined} editable={editable} onReset={() => quick('DELETE', '/models')} />
        <ul className="service-list">
          {models.list.map((m) => (
            <Row
              key={m.id}
              title={m.label}
              detail={[whereOf(m), m.allowedGroups?.length ? `Gruppen: ${m.allowedGroups.join(', ')}` : ''].filter(Boolean).join(' · ')}
              mark={m.id === models.defaultModel ? 'Standard' : undefined}
              action={editable ? 'Bearbeiten' : undefined}
              onAction={() => setOpen({ type: 'model', model: m })}
            />
          ))}
          {models.plugins.map((m) => (
            <Row key={m.id} title={m.label} detail="Aus einem Plugin" mark={m.id === models.defaultModel ? 'Standard' : undefined} />
          ))}
          {!models.list.length && !models.plugins.length && <Row title="Testmodell (ohne KI)" detail="Aktiv, bis ein echtes Modell eingetragen ist" />}
        </ul>
        {editable && (
          <button type="button" className="btn" onClick={() => setOpen({ type: 'model' })}>
            <Plus size={16} aria-hidden /> Modell hinzufügen
          </button>
        )}
        {models.list.length + models.plugins.length > 0 && (
          <div className="service-choices">
            <Choice label="Standardmodell" value={models.defaultModel} options={all} disabled={!editable} onChange={(v) => quickModels({ defaultModel: v })} />
            <Choice label="Für Nebenaufgaben" value={models.smallModel ?? ''} empty="Wie das Standardmodell" options={all} disabled={!editable} onChange={(v) => quickModels({ smallModel: v })} />
            <Choice label="Im Planmodus" value={models.planModel ?? ''} empty="Wie das Standardmodell" options={all} disabled={!editable} onChange={(v) => quickModels({ planModel: v })} />
            <label className="toggle">
              <input type="checkbox" checked={models.testModel} disabled={!editable} onChange={(e) => quickModels({ testModel: e.target.checked })} />
              <span>Testmodell zur Auswahl anbieten</span>
            </label>
          </div>
        )}
      </section>

      <section className="settings-section" aria-labelledby="dienste-h">
        <SectionHead id="dienste-h" title="Dienste" />
        <ul className="service-list">
          {SERVICES.map((s) => {
            const { value, source } = services[s.name];
            return (
              <Row
                key={s.name}
                title={s.label}
                detail={value ? whereOf(value) : s.use}
                off={!value}
                note={value && source === 'file' ? 'Konfigurationsdatei' : undefined}
                action={editable ? (value ? 'Bearbeiten' : 'Einrichten') : undefined}
                onAction={() => setOpen({ type: 'service', name: s.name })}
              >
                {s.name === 'embedding' && vectors && vectors.total > 0 && (
                  <p className="service-extra">
                    {busy ? `${vectors.done} von ${vectors.total} Wissenseinträgen berechnet` : 'Alle Wissenseinträge berechnet'}
                    {editable && (
                      <button type="button" className="link small" onClick={() => quick('POST', '/vectors', {})}>
                        Neu berechnen
                      </button>
                    )}
                  </p>
                )}
              </Row>
            );
          })}
        </ul>
      </section>

      <section className="settings-section" aria-labelledby="mcp-h">
        <SectionHead id="mcp-h" title="MCP-Server" source={mcp.list.length || mcp.source === 'ui' ? mcp.source : undefined} editable={editable} onReset={() => quick('DELETE', '/mcp')} />
        {mcp.list.length > 0 && (
          <ul className="service-list">
            {mcp.list.map((s) => (
              <Row key={s.name} title={s.name} detail={[s.description, hostOf(s.url)].filter(Boolean).join(' · ')} action={editable ? 'Bearbeiten' : undefined} onAction={() => setOpen({ type: 'mcp', server: s })} />
            ))}
          </ul>
        )}
        {!mcp.list.length && !editable && <p className="quiet">Keine eingetragen.</p>}
        {editable && (
          <button type="button" className="btn" onClick={() => setOpen({ type: 'mcp' })}>
            <Plus size={16} aria-hidden /> Server hinzufügen
          </button>
        )}
      </section>

      {open?.type === 'model' && (
        <ModelDialog
          model={open.model}
          onClose={close}
          onSave={(m) => {
            if (open.model) return saveModels({ list: asInput(models).list.map((x) => (x.id === m.id ? m : x)) });
            const id = modelId(m.model, ['testmodell', ...all.map((x) => x.id)]);
            // Das erste echte Modell löst das Testmodell als Standard ab
            return saveModels({ list: [...asInput(models).list, { ...m, id }], ...(models.list.length ? {} : { defaultModel: id }) });
          }}
          onRemove={() => saveModels({ list: asInput(models).list.filter((x) => x.id !== open.model!.id) })}
        />
      )}
      {open?.type === 'service' && (
        <ServiceDialog
          name={open.name}
          state={services[open.name]}
          onClose={close}
          onSave={(value) => send('PUT', `/${open.name}`, { value })}
          onReset={() => send('DELETE', `/${open.name}`)}
        />
      )}
      {open?.type === 'mcp' && (
        <McpDialog
          server={open.server}
          onClose={close}
          onSave={(s) => send('PUT', '/mcp', { list: open.server ? mcp.list.map((x) => (x.name === open.server!.name ? s : plain(x))) : [...mcp.list.map(plain), s] })}
          onRemove={() => send('PUT', '/mcp', { list: mcp.list.filter((x) => x.name !== open.server!.name).map(plain) })}
        />
      )}
    </>
  );
}

const plain = ({ name, description, url }: McpSetting): McpInput => ({ name, description, url });

// ───────────────────────── Bausteine ─────────────────────────

function SectionHead({ id, title, source, editable, onReset }: { id: string; title: string; source?: 'file' | 'ui'; editable?: boolean; onReset?(): void }) {
  return (
    <div className="service-head">
      <h2 id={id} className="section-title">
        {title}
      </h2>
      {source === 'file' && <span className="quiet small">Aus der Konfigurationsdatei</span>}
      {source === 'ui' && editable && (
        <button
          type="button"
          className="link small"
          onClick={() => {
            if (confirm(`Eigene Angaben unter „${title}“ verwerfen und wieder die Konfigurationsdatei verwenden?`)) onReset?.();
          }}
        >
          Auf Konfigurationsdatei zurücksetzen
        </button>
      )}
    </div>
  );
}

function Row({ title, detail, mark, note, off, action, onAction, children }: { title: string; detail: string; mark?: string; note?: string; off?: boolean; action?: string; onAction?(): void; children?: ReactNode }) {
  return (
    <li className="service-row">
      <div className="service-text">
        <p className={`service-name${off ? ' is-off' : ''}`}>
          {title}
          {mark && <span className="service-mark">{mark}</span>}
        </p>
        <p className="service-detail">{[detail, note].filter(Boolean).join(' · ')}</p>
        {children}
      </div>
      {action && (
        <button type="button" className="btn btn-quiet" aria-label={`${title}: ${action}`} onClick={onAction}>
          {action}
        </button>
      )}
    </li>
  );
}

function Choice({ label, value, options, empty, disabled, onChange }: { label: string; value: string; options: { id: string; label: string }[]; empty?: string; disabled: boolean; onChange(v: string): void }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} disabled={disabled} onChange={(e) => onChange(e.target.value)}>
        {empty && <option value="">{empty}</option>}
        {options.map((o) => (
          <option key={o.id} value={o.id}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

function Field({ label, value, onChange, placeholder, inputMode }: { label: string; value: string; onChange(v: string): void; placeholder?: string; inputMode?: 'url' | 'decimal' | 'numeric' }) {
  return (
    <label className="field">
      <span>{label}</span>
      <input value={value} placeholder={placeholder} inputMode={inputMode} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

/** undefined = gespeicherten Schlüssel behalten, leer = keiner */
function KeyField({ hasKey, value, onChange }: { hasKey: boolean; value: string | undefined; onChange(v: string | undefined): void }) {
  const kept = hasKey && value === undefined;
  return (
    <div className="field">
      <span className="field-row">
        <label htmlFor="dienst-schluessel">Schlüssel</label>
        {hasKey && (
          <button type="button" className="link small" onClick={() => onChange(kept ? '' : undefined)}>
            {kept ? 'Entfernen' : 'Gespeicherten behalten'}
          </button>
        )}
      </span>
      <input id="dienst-schluessel" type="password" value={value ?? ''} placeholder={kept ? 'Gespeichert' : 'Keiner'} autoComplete="new-password" onChange={(e) => onChange(e.target.value || (hasKey ? undefined : ''))} />
    </div>
  );
}

/** Modellname: Eingabe, nach „Modelle abrufen“ eine Auswahl aus dem, was der Server anbietet */
function ModelField({ value, placeholder, request, onChange, onFound }: { value: string; placeholder?: string; request: { baseUrl: string; apiKey?: string; id?: string; section?: ServiceSection }; onChange(v: string, contextWindow?: number): void; onFound(baseUrl: string): void }) {
  const [found, setFound] = useState<ModelDiscovery['models']>([]);
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const choose = (id: string, list = found) => onChange(id, list.find((m) => m.id === id)?.contextWindow);
  // Eine andere Adresse hat andere Modelle
  useEffect(() => setFound([]), [hostOf(request.baseUrl)]);

  const fetchModels = async () => {
    setState({ busy: true });
    try {
      const d = await adminApi<ModelDiscovery>('POST', `${BASE}/discover`, request);
      onFound(d.baseUrl);
      setFound(d.models);
      setState(d.models.length ? {} : { error: 'Der Server bietet keine Modelle an.' });
      if (d.models.length === 1 || (d.models.length && !value)) choose(d.models[0]!.id, d.models);
    } catch (e) {
      setState({ error: (e as Error).message });
    }
  };

  return (
    <div className="field">
      <span className="field-row">
        <label htmlFor="dienst-modell">Modell</label>
        <button type="button" className="link small" disabled={state.busy || !request.baseUrl.trim()} onClick={() => void fetchModels()}>
          {state.busy ? 'Wird abgerufen …' : 'Modelle abrufen'}
        </button>
      </span>
      {found.length ? (
        <select id="dienst-modell" value={value} onChange={(e) => choose(e.target.value)}>
          {!found.some((m) => m.id === value) && <option value={value}>{value || 'Bitte wählen'}</option>}
          {found.map((m) => (
            <option key={m.id} value={m.id}>
              {m.id}
            </option>
          ))}
        </select>
      ) : (
        <input id="dienst-modell" value={value} placeholder={placeholder} spellCheck={false} autoComplete="off" onChange={(e) => onChange(e.target.value)} />
      )}
      {state.error && <p className="error-text small">{state.error}</p>}
    </div>
  );
}

/** Rahmen aller Formulare: Testen, Speichern, Entfernen */
function EditDialog({ title, section, input, onClose, onSave, danger, children }: { title: string; section: ServiceSection; input(): unknown; onClose(): void; onSave(): Promise<void>; danger?: { label: string; question: string; run(): Promise<void> }[]; children: ReactNode }) {
  const [busy, setBusy] = useState<'test' | 'save' | null>(null);
  const [result, setResult] = useState<ServiceTest>();

  const act = async (kind: 'test' | 'save', fn: () => Promise<void>) => {
    setBusy(kind);
    setResult(undefined);
    try {
      await fn();
    } catch (e) {
      setResult({ ok: false, message: (e as Error).message });
    }
    setBusy(null);
  };
  const save = (fn: () => Promise<void>) =>
    act('save', async () => {
      await fn();
      onClose();
    });

  return (
    <Dialog
      title={title}
      onClose={onClose}
      footer={
        <>
          <button type="submit" form="dienst-form" className="btn btn-primary" disabled={!!busy}>
            {busy === 'save' ? 'Wird gespeichert …' : 'Speichern'}
          </button>
          <button type="button" className="btn" disabled={!!busy} onClick={() => void act('test', async () => setResult(await adminApi<ServiceTest>('POST', `${BASE}/${section}/test`, input())))}>
            {busy === 'test' ? 'Wird getestet …' : 'Verbindung testen'}
          </button>
          <span className="service-danger">
            {danger?.map((d) => (
              <button key={d.label} type="button" className="btn btn-quiet is-danger" disabled={!!busy} onClick={() => confirm(d.question) && void save(d.run)}>
                {d.label}
              </button>
            ))}
          </span>
        </>
      }
    >
      <form
        id="dienst-form"
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          void save(onSave);
        }}
      >
        {children}
        {result && (
          <p className={`service-result${result.ok ? '' : ' error-text'}`} role={result.ok ? 'status' : 'alert'}>
            {result.ok ? <Check size={18} aria-hidden /> : <WarningCircle size={18} aria-hidden />}
            <span>{result.message}</span>
          </p>
        )}
      </form>
    </Dialog>
  );
}

// ───────────────────────── Formulare ─────────────────────────

function ModelDialog({ model, onClose, onSave, onRemove }: { model?: Shown<ModelSetting>; onClose(): void; onSave(m: WithKey<ModelSetting>): Promise<void>; onRemove(): Promise<void> }) {
  const [m, setM] = useState<ModelSetting>(() => (model ? (({ hasKey: _, ...x }) => x)(model) : NEW_MODEL));
  const [key, setKey] = useState<string>();
  const [groupsText, setGroupsText] = useState(() => (model?.allowedGroups ?? []).join(', '));
  const [numbers, setNumbers] = useState({ contextWindow: String(m.contextWindow), maxOutputTokens: String(m.maxOutputTokens), temperature: String(m.temperature).replace('.', ','), topP: m.topP === undefined ? '' : String(m.topP).replace('.', ',') });
  const set = (p: Partial<ModelSetting>) => setM((x) => ({ ...x, ...p }));
  const num = (k: keyof typeof numbers) => (v: string) => setNumbers((x) => ({ ...x, [k]: v }));
  const value = (): WithKey<ModelSetting> => {
    const allowedGroups = [...new Set(groupsText.split(',').map((s) => s.trim()).filter(Boolean))];
    return {
      ...m,
      label: m.label.trim() || m.model.split('/').pop()!,
      contextWindow: parseNumber(numbers.contextWindow),
      maxOutputTokens: parseNumber(numbers.maxOutputTokens),
      temperature: parseNumber(numbers.temperature),
      topP: numbers.topP.trim() ? parseNumber(numbers.topP) : undefined,
      allowedGroups: allowedGroups.length ? allowedGroups : undefined,
      apiKey: key,
    };
  };

  return (
    <EditDialog
      title={model ? model.label : 'Modell hinzufügen'}
      section="models"
      input={() => ({ ...value(), id: m.id || 'neu' })}
      onClose={onClose}
      onSave={() => onSave(value())}
      danger={model && [{ label: 'Entfernen', question: `„${model.label}“ entfernen? Sitzungen mit diesem Modell gehen mit dem Standardmodell weiter.`, run: onRemove }]}
    >
      <Field label="Adresse" value={m.baseUrl} placeholder="http://server:8000/v1" inputMode="url" onChange={(baseUrl) => set({ baseUrl })} />
      <KeyField hasKey={!!model?.hasKey} value={key} onChange={setKey} />
      <ModelField
        value={m.model}
        placeholder="Qwen/Qwen3-30B-A3B-Instruct"
        request={{ baseUrl: m.baseUrl, apiKey: key, id: m.id || undefined }}
        onFound={(baseUrl) => set({ baseUrl })}
        onChange={(name, contextWindow) => {
          set({ model: name });
          if (contextWindow) num('contextWindow')(String(contextWindow));
        }}
      />
      <Field label="Name in der Auswahl" value={m.label} placeholder={m.model.split('/').pop() || undefined} onChange={(label) => set({ label })} />
      <Field label="Freigegeben für Gruppen oder Abteilungen (optional, durch Kommas getrennt)" value={groupsText} placeholder="Leer = alle Nutzer, z. B. Vertrieb, Einkauf" onChange={setGroupsText} />
      <div className="service-pair">
        <Field label="Kontextfenster (Token)" value={numbers.contextWindow} inputMode="numeric" onChange={num('contextWindow')} />
        <Field label="Längste Antwort (Token)" value={numbers.maxOutputTokens} inputMode="numeric" onChange={num('maxOutputTokens')} />
        <Field label="Temperatur" value={numbers.temperature} inputMode="decimal" onChange={num('temperature')} />
        <Field label="Top-P" value={numbers.topP} placeholder="Vorgabe des Servers" inputMode="decimal" onChange={num('topP')} />
      </div>
      <div className="service-toggles">
        <Toggle label="Kann Bilder sehen" on={m.vision} onChange={(vision) => set({ vision })} />
        <Toggle label="Denkmodus standardmäßig an" on={m.thinking} onChange={(thinking) => set({ thinking })} />
        <Toggle label="Werkzeugaufrufe als Text" on={!!m.textToolCalls} onChange={(textToolCalls) => set({ textToolCalls })} />
      </div>
    </EditDialog>
  );
}

function Toggle({ label, on, onChange }: { label: string; on: boolean; onChange(v: boolean): void }) {
  return (
    <label className="toggle">
      <input type="checkbox" checked={on} onChange={(e) => onChange(e.target.checked)} />
      <span>{label}</span>
    </label>
  );
}

function ServiceDialog({ name, state, onClose, onSave, onReset }: { name: ServiceName; state: ServicesView['services'][ServiceName]; onClose(): void; onSave(v: WithKey<ServiceSetting> | null): Promise<void>; onReset(): Promise<void> }) {
  const info = SERVICES.find((s) => s.name === name)!;
  const old = state.value;
  const [v, setV] = useState<ServiceSetting>({ baseUrl: old?.baseUrl ?? '', model: old?.model ?? '', voice: old?.voice ?? '', size: old?.size ?? '1024x1024', adapter: old?.adapter ?? 'openai-vision' });
  const [key, setKey] = useState<string>();
  const set = (p: Partial<ServiceSetting>) => setV((x) => ({ ...x, ...p }));
  const own = name === 'ocr' && v.adapter === 'http';
  const value = (): WithKey<ServiceSetting> => ({ ...v, apiKey: key });

  return (
    <EditDialog
      title={info.label}
      section={name}
      input={value}
      onClose={onClose}
      onSave={() => onSave(value())}
      danger={[
        ...(state.source === 'ui' ? [{ label: 'Zurücksetzen', question: `Eigene Angaben für „${info.label}“ verwerfen und wieder die Konfigurationsdatei verwenden?`, run: onReset }] : []),
        ...(old ? [{ label: 'Abschalten', question: `„${info.label}“ für alle abschalten?`, run: () => onSave(null) }] : []),
      ]}
    >
      {name === 'ocr' && (
        <label className="field">
          <span>Art</span>
          <select value={v.adapter} onChange={(e) => set({ adapter: e.target.value as ServiceSetting['adapter'] })}>
            <option value="openai-vision">Modell, das Bilder sehen kann</option>
            <option value="http">Eigener OCR-Dienst</option>
          </select>
        </label>
      )}
      <Field label="Adresse" value={v.baseUrl} placeholder={own ? 'http://server:9000/ocr' : info.example} inputMode="url" onChange={(baseUrl) => set({ baseUrl })} />
      {name !== 'search' && <KeyField hasKey={!!old?.hasKey} value={key} onChange={setKey} />}
      {name !== 'search' && !own && <ModelField value={v.model ?? ''} placeholder={info.model} request={{ baseUrl: v.baseUrl, apiKey: key, section: name }} onFound={(baseUrl) => set({ baseUrl })} onChange={(model) => set({ model })} />}
      {name === 'tts' && <Field label="Stimme" value={v.voice ?? ''} placeholder="af_heart" onChange={(voice) => set({ voice })} />}
      {name === 'images' && <Field label="Bildgröße" value={v.size ?? ''} placeholder="1024x1024" onChange={(size) => set({ size })} />}
      {name === 'embedding' && old && v.model !== old.model && <p className="quiet small">Mit einem anderen Modell werden alle Wissenseinträge neu berechnet.</p>}
    </EditDialog>
  );
}

function McpDialog({ server, onClose, onSave, onRemove }: { server?: Shown<McpSetting>; onClose(): void; onSave(s: McpInput): Promise<void>; onRemove(): Promise<void> }) {
  const [s, setS] = useState<McpSetting>(server ? plain(server) : { name: '', description: '', url: '' });
  const [key, setKey] = useState<string>();
  const set = (p: Partial<McpSetting>) => setS((x) => ({ ...x, ...p }));
  const value = (): McpInput => ({ ...s, apiKey: key, ...(server ? { was: server.name } : {}) });
  return (
    <EditDialog
      title={server ? server.name : 'MCP-Server hinzufügen'}
      section="mcp"
      input={value}
      onClose={onClose}
      onSave={() => onSave(value())}
      danger={server && [{ label: 'Entfernen', question: `MCP-Server „${server.name}“ für alle entfernen?`, run: onRemove }]}
    >
      <Field label="Name" value={s.name} placeholder="wiki" onChange={(name) => set({ name })} />
      <Field label="Wofür ist er da?" value={s.description} placeholder="Firmen-Wiki durchsuchen" onChange={(description) => set({ description })} />
      <Field label="Adresse" value={s.url} placeholder="http://server:3000/mcp" inputMode="url" onChange={(url) => set({ url })} />
      <KeyField hasKey={!!server?.hasKey} value={key} onChange={setKey} />
    </EditDialog>
  );
}
