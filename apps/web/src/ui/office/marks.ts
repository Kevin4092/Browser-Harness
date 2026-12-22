import { useEffect, useRef } from 'react';

/** Welche Markierungen sind seit dem letzten Mal dazugekommen? */
export function newMarks(before: ReadonlySet<string>, now: readonly string[]): string[] {
  return now.filter((k) => !before.has(k));
}

/** Ruft show mit der ersten neuen Markierung auf, damit die Ansicht dorthin springt, wo gerade gearbeitet wurde */
export function useNewestMark(marks: string[], show: (key: string) => void): void {
  const seen = useRef<ReadonlySet<string>>(new Set());
  const fn = useRef(show);
  fn.current = show;
  const joined = marks.join('\n');
  useEffect(() => {
    const first = newMarks(seen.current, marks)[0];
    seen.current = new Set(marks);
    if (first !== undefined) fn.current(first);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [joined]);
}
