/**
 * Rundgang: Karte neben dem markierten Element ([data-tour="…"]), Rest abgedunkelt. Immer eingehängt (App.tsx).
 * Beim ersten Start zuerst die Frage, für Bestandsnutzer nur ein einmaliger Hinweis. Logik: state/features/tour.ts.
 */
import { type ReactNode, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { app } from '../../state/app';
import {
  answerOffer,
  type Box,
  handleTourKey,
  isTourBlocked,
  markTourDone,
  NARROW_QUERY,
  placeCard,
  stepAfter,
  stepCounter,
  stepText,
  TOUR_STEPS,
  tourStartDecision,
} from '../../state/features/tour';
import { PALETTE_SHORTCUT, useApp } from '../hooks';

export function Tour() {
  const tour = useApp((s) => s.tour);
  const dialog = useApp((s) => !!s.dialog);
  const pending = useApp((s) => s.pending.length);
  // Ankündigungen: neu zeichnen, wenn sie sich ändern oder weggeklickt werden
  useApp((s) => s.config);
  useApp((s) => s.dismissedAnnouncements);
  const [prompt, setPrompt] = useState<'offer' | 'hint' | null>(null);
  const decided = useRef(false);

  // nur einmal je Seitenaufruf, mit dem Stand direkt nach dem Laden
  useEffect(() => {
    if (decided.current) return;
    decided.current = true;
    const decision = tourStartDecision({ onboardingDone: app.state.settings.onboardingDone, sessionCount: app.state.sessions.length });
    if (decision === 'none') return;
    if (decision === 'hint') void markTourDone(app);
    setPrompt(decision);
  }, []);

  // aus Palette oder Hilfe gestartet: Frage und Hinweis sind erledigt
  useEffect(() => {
    if (!tour) return;
    setPrompt(null);
    if (!app.state.settings.onboardingDone) void markTourDone(app);
  }, [tour]);

  if (tour) return dialog || pending ? null : <Steps step={tour.step} />;
  if (!prompt || isTourBlocked({ dialog, pending, announcements: app.activeAnnouncements() })) return null;
  return prompt === 'offer' ? <Offer onAnswer={() => setPrompt(null)} /> : <Hint onClose={() => setPrompt(null)} />;
}

function Offer({ onAnswer }: { onAnswer(): void }) {
  const answer = (choice: 'start' | 'later' | 'never') => {
    onAnswer();
    void answerOffer(choice, app);
  };
  return (
    <Layer mark={null} onClose={() => answer('later')}>
      <h2 id="tour-title" className="tour-title">
        Kurzer Rundgang?
      </h2>
      <p id="tour-text">Ich zeige dir in einer Minute das Wichtigste, an einem Beispielordner.</p>
      <div className="tour-actions">
        <button type="button" className="btn btn-quiet" onClick={() => answer('never')}>
          Nicht mehr zeigen
        </button>
        <button type="button" className="btn btn-quiet" onClick={() => answer('later')}>
          Später
        </button>
        <button type="button" className="btn btn-primary" onClick={() => answer('start')}>
          Rundgang starten
        </button>
      </div>
    </Layer>
  );
}

/** Bestandsnutzer: nicht modal, die Arbeit geht weiter */
function Hint({ onClose }: { onClose(): void }) {
  return (
    <aside className="tour-hint" role="status">
      <p>Neu: Ein kurzer Rundgang zeigt dir das Wichtigste. Du findest ihn in der Hilfe unter „Rundgang wiederholen“.</p>
      <div className="tour-actions">
        <button
          type="button"
          className="btn btn-quiet"
          onClick={() => {
            onClose();
            app.go('help');
          }}
        >
          Zur Hilfe
        </button>
        <button type="button" className="btn btn-primary" onClick={onClose}>
          Verstanden
        </button>
      </div>
    </aside>
  );
}

const end = () => app.feature.set({ tour: null });

/** Ist die Seitenleiste wegen der Fensterbreite ausgeblendet? */
function useNarrow(): boolean {
  return useSyncExternalStore(
    (changed) => {
      const query = window.matchMedia(NARROW_QUERY);
      query.addEventListener('change', changed);
      return () => query.removeEventListener('change', changed);
    },
    () => window.matchMedia(NARROW_QUERY).matches,
  );
}

function Steps({ step }: { step: number }) {
  const index = Math.min(Math.max(step, 0), TOUR_STEPS.length - 1);
  const current = TOUR_STEPS[index]!;
  const last = stepAfter(index, 1) === null;
  const narrow = useNarrow();

  // Für den vierten Schritt den Seitenbereich zeigen, ohne die Einstellung zu ändern; danach wie vorher
  useEffect(() => {
    if (current.mark !== 'seitenbereich') return;
    const before = app.state.side;
    app.feature.set({ side: { open: true, tab: 'changes' } });
    return () => app.feature.set({ side: before });
  }, [current.mark]);

  const move = (delta: 1 | -1) => {
    const next = stepAfter(index, delta);
    app.feature.set({ tour: next === null ? null : { step: next } });
  };

  return (
    <Layer mark={current.mark} onClose={end}>
      <p className="tour-counter">{stepCounter(index)}</p>
      <div aria-live="polite">
        <h2 id="tour-title" className="tour-title">
          {current.title}
        </h2>
        <p id="tour-text">{stepText(current, narrow, PALETTE_SHORTCUT)}</p>
      </div>
      <div className="tour-actions">
        <button type="button" className={`btn ${last ? 'btn-primary' : 'btn-quiet'} tour-end`} onClick={end}>
          Beenden
        </button>
        <button type="button" className="btn btn-quiet" disabled={index === 0} onClick={() => move(-1)}>
          Zurück
        </button>
        {!last && (
          <button type="button" className="btn btn-primary" onClick={() => move(1)}>
            Weiter
          </button>
        )}
      </div>
    </Layer>
  );
}

/**
 * Modales <dialog> über das ganze Fenster: Der Rest ist gesperrt (Fokus bleibt auf der Karte). Das markierte Element wird
 * durch einen Rahmen ausgespart; ohne Marke steht die Karte mittig.
 */
function Layer({ mark, onClose, children }: { mark: string | null; onClose(): void; children: ReactNode }) {
  const layer = useRef<HTMLDialogElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  const view = useApp((s) => s.view);
  const sideOpen = useApp((s) => s.side.open);
  const [at, setAt] = useState<{ spot: Box; left: number; top: number } | null>(null);

  // vor dem Messen öffnen, sonst hat die Karte keine Größe
  useLayoutEffect(() => {
    const d = layer.current!;
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    d.showModal();
    const onKey = (e: KeyboardEvent) => handleTourKey(e, () => closeRef.current());
    const onCancel = (e: Event) => {
      e.preventDefault();
      closeRef.current();
    };
    // Einfangphase: vor dem Esc der App, das die laufende Aufgabe abbricht
    window.addEventListener('keydown', onKey, true);
    d.addEventListener('cancel', onCancel);
    return () => {
      window.removeEventListener('keydown', onKey, true);
      d.removeEventListener('cancel', onCancel);
      d.close();
      if (opener?.isConnected) opener.focus();
    };
  }, []);

  useLayoutEffect(() => {
    const target = mark ? document.querySelector<HTMLElement>(`[data-tour="${mark}"]`) : null;
    target?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    const measure = () => {
      const r = target?.getBoundingClientRect() ?? null;
      const size = card.current!.getBoundingClientRect();
      const pos = placeCard(r, size, { width: window.innerWidth, height: window.innerHeight });
      setAt(pos && r ? { ...pos, spot: { left: r.left, top: r.top, width: r.width, height: r.height } } : null);
    };
    measure();
    const frame = requestAnimationFrame(measure);
    const observer = new ResizeObserver(measure);
    observer.observe(document.body);
    observer.observe(card.current!);
    if (target) observer.observe(target);
    window.addEventListener('resize', measure);
    window.addEventListener('scroll', measure, true);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      window.removeEventListener('resize', measure);
      window.removeEventListener('scroll', measure, true);
    };
  }, [mark, view, sideOpen]);

  // jeder Schritt beginnt auf dem Hauptknopf
  useEffect(() => {
    card.current?.querySelector<HTMLButtonElement>('.btn-primary')?.focus();
  }, [mark]);

  return (
    <dialog ref={layer} className={`tour-layer${at ? '' : ' is-dim'}`} aria-labelledby="tour-title" aria-describedby="tour-text">
      {at && <div className="tour-spot" style={at.spot} aria-hidden />}
      <div ref={card} className={`tour-card${at ? '' : ' is-center'}`} style={at ? { left: at.left, top: at.top } : undefined}>
        {children}
      </div>
    </dialog>
  );
}
