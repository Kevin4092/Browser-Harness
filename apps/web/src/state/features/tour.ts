/**
 * Rundgang beim ersten Start: Startbedingung, Schritte, Lage der Karte, Start und Ende.
 * Zustand: AppState.tour, Einstellung settings.onboardingDone. Die Oberfläche liegt in ui/features/Tour.tsx.
 */
import { app } from '../app';

export interface TourStep {
  /** Wert der data-tour-Marke in der Oberfläche */
  mark: 'dateien' | 'eingabe' | 'modus' | 'seitenbereich' | 'palette' | 'hilfe';
  title: string;
  /** `{kuerzel}` ersetzt die Oberfläche durch das Palettenkürzel */
  text: string;
  /** Fassung für schmale Fenster, in denen die Seitenleiste mit der Marke ausgeblendet ist */
  narrowText?: string;
}

/** Wie in styles/layout.css: bis zu dieser Breite ist die Seitenleiste ausgeblendet */
export const NARROW_QUERY = '(max-width: 760px)';

export const TOUR_STEPS: TourStep[] = [
  { mark: 'dateien', title: 'Dein Projekt', text: 'Hier wählst du den Ordner, in dem ich arbeite. Nichts verlässt die Firma. Darunter stehen seine Sitzungen und Dateien.', narrowText: 'Ich arbeite direkt in deinem Ordner; nichts verlässt die Firma. Mit @ in der Eingabe findest du seine Dateien. In einem breiteren Fenster stehen sie links.' },
  { mark: 'eingabe', title: 'Deine Eingabe', text: 'Schreib hier, was ich tun soll. Mit @ nennst du eine Datei, mit / wählst du einen Befehl, und über „Anhängen“ gibst du mir eine Datei von außerhalb zum Lesen.' },
  { mark: 'modus', title: 'Fragt vor jeder Änderung', text: 'In der Voreinstellung „Vor Änderungen fragen“ zeige ich dir jede Änderung, bevor ich sie mache. Hier stellst du das um.' },
  { mark: 'seitenbereich', title: 'Änderungen und Rückgängig', text: 'Unter „Änderungen“ siehst du, was ich an deinen Dateien geändert habe. Mit „Hierhin zurück“ nimmst du es wieder zurück.' },
  { mark: 'palette', title: 'Suchen und springen', text: 'Mit {kuerzel} oder diesem Knopf findest du Sitzungen, Assistenten, Befehle, Dateien und Aktionen.', narrowText: 'Mit {kuerzel} findest du Sitzungen, Assistenten, Befehle, Dateien und Aktionen.' },
  { mark: 'hilfe', title: 'Hilfe', text: 'Hier ist alles ausführlich erklärt. Mit „Rundgang wiederholen“ siehst du diesen Rundgang noch einmal.', narrowText: 'Mit /hilfe in der Eingabe öffnest du die ausführliche Erklärung. Dort siehst du mit „Rundgang wiederholen“ diesen Rundgang noch einmal.' },
];

export function stepText(step: TourStep, narrow: boolean, shortcut: string): string {
  return ((narrow && step.narrowText) || step.text).replace('{kuerzel}', shortcut);
}

// ───────────────────────── Startbedingung ─────────────────────────

/** `offer`: neuer Nutzer, erste Karte. `hint`: Bestandsnutzer, einmaliger Hinweis auf die Hilfe. */
export function tourStartDecision({ onboardingDone, sessionCount }: { onboardingDone: boolean; sessionCount: number }): 'offer' | 'hint' | 'none' {
  if (onboardingDone) return 'none';
  return sessionCount ? 'hint' : 'offer';
}

/**
 * Warten, solange ein Dialog, eine Rückfrage oder eine Ankündigung offen ist. Ankündigungen, die man nicht wegklicken kann,
 * zählen nicht: Sonst käme der Rundgang nie.
 */
export function isTourBlocked({ dialog, pending, announcements }: { dialog: boolean; pending: number; announcements: { level: string; dismissible?: boolean }[] }): boolean {
  return dialog || pending > 0 || announcements.some((a) => a.level !== 'wichtig' && a.dismissible !== false);
}

// ───────────────────────── Ablauf ─────────────────────────

/** Ausschnitt des AppControllers, den der Rundgang braucht (für Tests austauschbar) */
export interface TourHost {
  state: {
    folders: readonly unknown[];
    session: { messages: readonly unknown[] };
    live: { running: boolean };
    tour: { step: number } | null;
  };
  startDemo(): Promise<void>;
  go(view: 'work'): void;
  updateSettings(patch: { onboardingDone: boolean }, pushToWorker?: boolean): Promise<void>;
  feature: { set(patch: { tour: { step: number } | null }): void };
}

let starting = false;

/**
 * Rundgang beginnen. Die Marken gibt es nur in der Arbeitsansicht. Den Beispielordner binde ich nur in ein leeres Gespräch
 * ohne Ordner ein: Ein zweiter Ordner würde die Pfade des eigenen verschieben.
 */
export async function runTour(host: TourHost): Promise<void> {
  if (starting) return;
  starting = true;
  try {
    const s = host.state;
    if (!s.folders.length && !s.session.messages.length && !s.live.running) await host.startDemo();
    host.go('work');
    host.feature.set({ tour: { step: 0 } });
  } finally {
    starting = false;
  }
}

/** Rundgang (erneut) starten – aus Palette und Hilfe */
export function startTour(): void {
  void runTour(app);
}

/** Merken, dass die Frage beantwortet ist. Ein Speicherfehler hält den Rundgang nicht auf. */
export async function markTourDone(host: TourHost): Promise<void> {
  await host.updateSettings({ onboardingDone: true }, false).catch(() => undefined);
}

export async function answerOffer(choice: 'start' | 'later' | 'never', host: TourHost): Promise<void> {
  if (choice === 'later') return;
  await markTourDone(host);
  if (choice === 'start') await runTour(host);
}

/** Nächster oder voriger Schritt; `null` = der Rundgang ist zu Ende */
export function stepAfter(step: number, delta: 1 | -1): number | null {
  const next = Math.max(0, step + delta);
  return next < TOUR_STEPS.length ? next : null;
}

export function stepCounter(step: number): string {
  return `${step + 1} von ${TOUR_STEPS.length}`;
}

/**
 * Esc beendet den Rundgang. In der Einfangphase aufrufen: Das Ereignis darf die App nicht erreichen, sonst bricht sie eine
 * laufende Aufgabe ab.
 */
export function handleTourKey(e: Pick<KeyboardEvent, 'key' | 'preventDefault' | 'stopPropagation'>, end: () => void): void {
  if (e.key !== 'Escape') return;
  e.preventDefault();
  e.stopPropagation();
  end();
}

/**
 * Esc der App, das die laufende Aufgabe abbricht: nur beim ersten Anschlag. Sonst bricht eine gedrückt gehaltene Taste ab,
 * nachdem sie gerade erst den Rundgang oder einen Dialog geschlossen hat.
 */
export function isAbortKey(e: Pick<KeyboardEvent, 'key' | 'repeat' | 'defaultPrevented'>): boolean {
  return e.key === 'Escape' && !e.repeat && !e.defaultPrevented;
}

// ───────────────────────── Lage der Karte ─────────────────────────

export interface Box {
  left: number;
  top: number;
  width: number;
  height: number;
}

const GAP = 12;
const EDGE = 8;

/**
 * Karte neben das Element setzen: rechts, links, darunter, darüber. `null` = mittig (Marke fehlt, ist ausgeblendet oder
 * außerhalb des Fensters, oder nirgends ist Platz).
 */
export function placeCard(target: Box | null, card: { width: number; height: number }, viewport: { width: number; height: number }): { left: number; top: number } | null {
  if (!target || target.width <= 0 || target.height <= 0) return null;
  const right = target.left + target.width;
  const bottom = target.top + target.height;
  if (right <= 0 || bottom <= 0 || target.left >= viewport.width || target.top >= viewport.height) return null;

  const maxLeft = viewport.width - card.width - EDGE;
  const maxTop = viewport.height - card.height - EDGE;
  const clamp = (v: number, max: number) => Math.max(EDGE, Math.min(v, max));

  if (right + GAP <= maxLeft) return { left: right + GAP, top: clamp(target.top, maxTop) };
  const before = target.left - GAP - card.width;
  if (before >= EDGE) return { left: before, top: clamp(target.top, maxTop) };
  if (bottom + GAP <= maxTop) return { left: clamp(target.left, maxLeft), top: bottom + GAP };
  const above = target.top - GAP - card.height;
  if (above >= EDGE) return { left: clamp(target.left, maxLeft), top: above };
  return null;
}
