/** Festes Budget an Modellaufrufen: Ein Teil bleibt immer für Bericht und Belegprüfung reserviert. */
export class Budget {
  constructor(
    readonly max: number,
    readonly reserve: number,
    public used = 0,
  ) {}

  /** Noch so viele Aufrufe für die Recherche selbst */
  get research(): number {
    return Math.max(0, this.max - this.reserve - this.used);
  }

  /** Noch so viele Aufrufe insgesamt (Bericht und Prüfung dürfen die Reserve nutzen) */
  get left(): number {
    return Math.max(0, this.max - this.used);
  }

  /** false, wenn nichts mehr frei ist; dann wird abgeschlossen statt abgebrochen */
  take(phase: 'research' | 'report'): boolean {
    if ((phase === 'research' ? this.research : this.left) < 1) return false;
    this.used++;
    return true;
  }
}
