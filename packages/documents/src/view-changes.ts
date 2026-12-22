/**
 * Was hat sich geändert? Verglichen werden Inhalte statt Positionen: Eine eingefügte Folie oder ein neuer Absatz
 * lässt den Rest nicht als geändert erscheinen.
 */
export function changedIndexes(before: string[], after: string[]): number[] {
  const left = new Map<string, number>();
  for (const t of before) left.set(t, (left.get(t) ?? 0) + 1);
  const out: number[] = [];
  after.forEach((t, i) => {
    const n = left.get(t) ?? 0;
    if (n) left.set(t, n - 1);
    else out.push(i);
  });
  return out;
}
