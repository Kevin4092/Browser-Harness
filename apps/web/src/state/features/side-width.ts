/** Breite des Seitenbereichs: Grenzen, Tasten und Merken je Nutzer in diesem Browser. Dieselben Grenzen stehen in feature-seitenbereich.css. */
export const PANEL_MIN = 300;
export const CHAT_MIN = 420;
const STEP = 16;
const BIG_STEP = 64;

/** Größte Breite bei gegebener Arbeitsfläche; im Zweifel gewinnt das Minimum des Seitenbereichs */
export const panelMax = (area: number): number => Math.max(PANEL_MIN, Math.floor(area - CHAT_MIN));

export const clampWidth = (width: number, area: number): number => Math.round(Math.min(Math.max(width, PANEL_MIN), panelMax(area)));

/** Neue Breite für eine Taste am Ziehgriff (er sitzt links: Pfeil nach links macht breiter); null = Taste gehört nicht dazu */
export function keyWidth(key: string, width: number, area: number, big = false): number | null {
  const step = big ? BIG_STEP : STEP;
  if (key === 'ArrowLeft') return clampWidth(width + step, area);
  if (key === 'ArrowRight') return clampWidth(width - step, area);
  if (key === 'Home') return PANEL_MIN;
  if (key === 'End') return panelMax(area);
  return null;
}

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

function browserStorage(): Store | undefined {
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage;
  } catch {
    return undefined;
  }
}

const key = (userId: string) => `bh.seitenbreite:${userId}`;

/** Selbst gewählte Breite; null = keine, dann entscheidet das Layout */
export function readWidth(userId: string, storage: Store | undefined = browserStorage()): number | null {
  try {
    const n = Number(storage?.getItem(key(userId)));
    return Number.isFinite(n) && n >= PANEL_MIN ? Math.round(n) : null;
  } catch {
    return null;
  }
}

export function writeWidth(userId: string, width: number | null, storage: Store | undefined = browserStorage()): void {
  try {
    if (width === null) storage?.removeItem(key(userId));
    else storage?.setItem(key(userId), String(width));
  } catch {
    /* Ohne Speicher gilt die Breite nur bis zum Neuladen */
  }
}
