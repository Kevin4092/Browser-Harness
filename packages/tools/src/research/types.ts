import type { ResearchDepth, ResearchPlan, ResearchSourceKind } from '@bh/agent-core';

export interface DepthLimits {
  /** Modellaufrufe insgesamt */
  calls: number;
  /** davon für Bericht und Prüfung zurückgehalten */
  reserve: number;
  rounds: number;
  /** Suchanfragen je Runde */
  queries: number;
  /** Quellen je Runde */
  pages: number;
  /** Zeichen je Quelle im Auszug */
  excerpt: number;
  /** höchstens so viele Fakten gehen in den Bericht */
  facts: number;
  /** höchstens so viele Teilfragen */
  subquestions: number;
  /** höchstens so viele Aussagen je Abschnitt (begrenzt auch die Belegprüfung) */
  points: number;
}

export const DEPTHS: Record<ResearchDepth, DepthLimits> = {
  kurz: { calls: 12, reserve: 4, rounds: 2, queries: 3, pages: 5, excerpt: 6000, facts: 30, subquestions: 4, points: 3 },
  normal: { calls: 30, reserve: 7, rounds: 3, queries: 4, pages: 6, excerpt: 7000, facts: 50, subquestions: 6, points: 5 },
  gründlich: { calls: 60, reserve: 11, rounds: 5, queries: 5, pages: 8, excerpt: 8000, facts: 80, subquestions: 7, points: 6 },
};

export const depthOf = (v: unknown): ResearchDepth => {
  const s = String(v ?? '').toLowerCase().trim();
  return s === 'kurz' ? 'kurz' : s === 'gründlich' || s === 'gruendlich' || s === 'tief' ? 'gründlich' : 'normal';
};

export const SOURCE_KINDS: ResearchSourceKind[] = ['web', 'dateien', 'wissen', 'browser'];

export type DocKind = 'web' | 'datei' | 'wissen' | 'browser';

export interface SourceDoc {
  kind: DocKind;
  /** Adresse bzw. Pfad */
  ref: string;
  title: string;
  /** ohne = gelesen, aber nichts Brauchbares; doppelt = gleicher Inhalt wie eine andere Quelle */
  status: 'gelesen' | 'ohne' | 'doppelt' | 'fehler';
  round: number;
  note?: string;
  hash?: string;
}

export interface Fact {
  id: number;
  /** Nummer der Teilfrage, ab 0 */
  sub: number;
  text: string;
  /** wörtlich aus der Quelle, vom Code geprüft */
  quote: string;
  doc: string;
}

export type Verdict = 'belegt' | 'teilweise' | 'nicht belegt';

export interface Claim {
  text: string;
  /** Kennungen der Fakten, die die Aussage stützen */
  refs: number[];
}

export interface Draft {
  summary: Claim[];
  sections: { sub: number; points: Claim[] }[];
  conflicts: Claim[];
  open: string[];
}

export interface ResearchState {
  v: 1;
  id: string;
  question: string;
  plan: ResearchPlan;
  phase: 'suchen' | 'bericht' | 'fertig';
  created: number;
  updated: number;
  round: number;
  /** die laufende Runde ist vollständig ausgewertet */
  roundDone: boolean;
  queries: { web: string[]; internal: string[] };
  /** schon gestellte Web-Suchanfragen */
  asked: string[];
  docs: Record<string, SourceDoc>;
  facts: Fact[];
  /** offene Teilfragen (ab 0) und Widersprüche aus der Lückenprüfung */
  openSubs: number[];
  conflicts: string[];
  calls: number;
  droppedQuotes: number;
  /** Fakten, die in unlesbaren Modellantworten steckten */
  lostFacts?: number;
  down: string[];
  unreachable: { ref: string; reason: string }[];
  draft?: Draft;
  /** Urteile der Belegprüfung je Aussage */
  verdicts: Record<string, Verdict>;
  rewritten?: boolean;
  /** Zieldatei, sobald geschrieben */
  written?: string;
}
