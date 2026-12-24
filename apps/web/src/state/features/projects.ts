/**
 * Projekte in der Seitenleiste: Ein Projekt ist der Ordner, in dem gearbeitet wird (oder mehrere zusammen).
 * Ohne Zugriff auf den AppController, damit alles in Node testbar ist.
 */
import type { SessionMeta } from '../../agent/protocol';

export interface ProjectFolder {
  id: string;
  name: string;
  kind: string;
}

/** Eingebundene Ordner; ist keiner eingebunden, die der offenen Sitzung (sie warten auf die Freigabe) */
export function currentProject(mounted: readonly ProjectFolder[], session: readonly ProjectFolder[]): readonly ProjectFolder[] {
  return mounted.length ? mounted : session;
}

export function projectLabel(folders: readonly ProjectFolder[]): string {
  if (!folders.length) return 'Kein Projekt';
  return folders.length === 1 ? folders[0]!.name : `${folders[0]!.name} + ${folders.length - 1}`;
}

/** Hochgeladene Ordner bekommen jedes Mal eine neue Kennung, deshalb zählt dort der Name */
const same = (a: ProjectFolder, b: ProjectFolder): boolean => a.id === b.id || (a.kind === 'upload' && b.kind === 'upload' && a.name === b.name);

export function inProject(session: Pick<SessionMeta, 'folders'>, project: readonly ProjectFolder[]): boolean {
  return session.folders.some((f) => project.some((p) => same(f, p)));
}

/**
 * Eingebundene Ordner, die eine andere Sitzung nichts angehen. Hochgeladene bleiben: Ihre Änderungen liegen nur im
 * Arbeitsspeicher. Eine Sitzung ohne Ordner lässt alles, wie es ist.
 */
export function foldersToClose(mounted: readonly ProjectFolder[], session: readonly ProjectFolder[]): ProjectFolder[] {
  if (!session.length) return [];
  return mounted.filter((m) => m.kind !== 'upload' && !session.some((s) => s.id === m.id));
}

export interface DayGroup<T> {
  label: string;
  items: T[];
}

/** Nach Kalendertagen gliedern; die Reihenfolge der Liste (neueste zuerst) bleibt */
export function groupByDay<T extends { updated: number }>(list: readonly T[], now = Date.now()): DayGroup<T>[] {
  const day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const since = (days: number) => {
    const d = new Date(day);
    d.setDate(d.getDate() - days);
    return d.getTime();
  };
  const limits: [string, number][] = [
    ['Heute', since(0)],
    ['Gestern', since(1)],
    ['Letzte 7 Tage', since(7)],
    ['Letzte 30 Tage', since(30)],
    ['Älter', -Infinity],
  ];
  const groups = limits.map(([label]) => ({ label, items: [] as T[] }));
  for (const x of list) groups[limits.findIndex(([, from]) => x.updated >= from)]!.items.push(x);
  return groups.filter((g) => g.items.length);
}
