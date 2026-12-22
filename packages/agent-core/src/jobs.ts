/** Hintergrundaufgaben (wie Bash mit run_in_background, BashOutput, KillShell). */

/** Stand einer laufenden Tiefen Recherche */
export interface JobProgress {
  phase: string;
  /** 0 = noch keine Suchrunde */
  round: number;
  rounds: number;
  /** gelesene Quellen */
  sources: number;
  /** aktuelle Teilfrage */
  current?: string;
  calls: number;
  maxCalls: number;
}

export interface JobView {
  id: string;
  kind: 'python' | 'shell' | 'recherche';
  title: string;
  status: 'running' | 'done' | 'failed' | 'stopped';
  started: number;
  ended?: number;
  /** letzte Ausgabezeilen */
  tail: string;
  /** Kennung des Vorgangs, z. B. der Recherche (die Nummer job_1 beginnt nach dem Neuladen wieder vorn) */
  ref?: string;
  /** Sitzung, die die Aufgabe gestartet hat */
  owner?: string;
  progress?: JobProgress;
  /** Der Nutzer hat „Jetzt abschließen“ gewählt */
  finishing?: boolean;
}

export interface JobControl {
  progress(p: JobProgress): void;
  /** Ergebnis, das nach dem Ende als Nachricht in den Chat der Sitzung gehört (Markdown) */
  report(markdown: string): void;
  /** „Jetzt abschließen“: nichts Neues mehr anfangen, mit dem bisherigen Stand enden */
  finish: AbortSignal;
}

interface Job extends JobView {
  output: string;
  readOffset: number;
  ctl: AbortController;
  finishCtl: AbortController;
  done: Promise<void>;
  reported: boolean;
  result?: string;
}

export class JobManager {
  private jobs = new Map<string, Job>();
  private seq = 0;

  constructor(private onChange: (jobs: JobView[]) => void = () => {}) {}

  private view(j: Job): JobView {
    return { id: j.id, kind: j.kind, title: j.title, status: j.status, started: j.started, ended: j.ended, tail: j.output.slice(-2000), ref: j.ref, owner: j.owner, progress: j.progress, finishing: j.finishing };
  }

  private changed(): void {
    this.onChange(this.list());
  }

  list(): JobView[] {
    return [...this.jobs.values()].map((j) => this.view(j));
  }

  /**
   * Startet eine Aufgabe; `run` bekommt einen eigenen Abbruch-Signal (unabhängig vom
   * Nutzer-Zug, damit die Aufgabe weiterläuft) und eine Ausgabefunktion.
   */
  start(
    kind: JobView['kind'],
    title: string,
    run: (signal: AbortSignal, append: (text: string) => void, control: JobControl) => Promise<{ ok: boolean; summary: string }>,
    opts: { ref?: string; owner?: string } = {},
  ): JobView {
    const id = `job_${++this.seq}`;
    const ctl = new AbortController();
    const finishCtl = new AbortController();
    const job: Job = { id, kind, title, status: 'running', started: Date.now(), tail: '', output: '', readOffset: 0, ctl, finishCtl, done: Promise.resolve(), reported: false, ref: opts.ref, owner: opts.owner };
    const control: JobControl = {
      progress: (p) => {
        job.progress = p;
        this.changed();
      },
      report: (markdown) => {
        job.result = markdown;
      },
      finish: finishCtl.signal,
    };
    const append = (t: string) => {
      job.output += t;
      if (job.output.length > 500_000) {
        const cut = job.output.length - 400_000;
        job.output = '…(ältere Ausgabe verworfen)\n' + job.output.slice(cut);
        job.readOffset = Math.max(0, job.readOffset - cut);
      }
      this.changed();
    };
    // Erst im nächsten Schritt starten, damit die Aufgabe beim ersten Fortschritt schon eingetragen ist
    job.done = Promise.resolve()
      .then(() => run(ctl.signal, append, control))
      .then((r) => {
        if (job.status === 'running') job.status = r.ok ? 'done' : 'failed';
        if (r.summary) append(`\n${r.summary}`);
      })
      .catch((e) => {
        if (job.status === 'running') job.status = ctl.signal.aborted ? 'stopped' : 'failed';
        append(`\n[Fehler] ${(e as Error)?.message ?? e}`);
      })
      .finally(() => {
        job.ended = Date.now();
        this.changed();
      });
    this.jobs.set(id, job);
    this.changed();
    return this.view(job);
  }

  /** Neue Ausgabe seit dem letzten Abholen; wartet optional bis zum Ende (max. waitMs). */
  async output(id: string, waitMs = 0): Promise<{ job: JobView; newOutput: string } | null> {
    const j = this.jobs.get(id);
    if (!j) return null;
    if (waitMs > 0 && j.status === 'running') await Promise.race([j.done, new Promise((r) => setTimeout(r, waitMs))]);
    const newOutput = j.output.slice(j.readOffset);
    j.readOffset = j.output.length;
    if (j.status !== 'running') j.reported = true;
    return { job: this.view(j), newOutput };
  }

  stop(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'running') return false;
    j.status = 'stopped';
    j.ctl.abort();
    this.changed();
    return true;
  }

  /** „Jetzt abschließen“; false, wenn die Aufgabe nicht (mehr) läuft */
  finish(id: string): boolean {
    const j = this.jobs.get(id);
    if (!j || j.status !== 'running' || j.finishing) return false;
    j.finishing = true;
    j.finishCtl.abort();
    this.changed();
    return true;
  }

  /** Ergebnisse beendeter Aufgaben, die noch nicht im Chat stehen; jedes wird nur einmal geliefert */
  takeReports(): { owner?: string; markdown: string; job: JobView }[] {
    const out: { owner?: string; markdown: string; job: JobView }[] = [];
    for (const j of this.jobs.values()) {
      if (j.status === 'running' || j.result === undefined) continue;
      out.push({ owner: j.owner, markdown: j.result, job: this.view(j) });
      j.result = undefined;
      j.reported = true;
    }
    return out;
  }

  stopAll(): void {
    for (const j of this.jobs.values()) if (j.status === 'running') this.stop(j.id);
  }

  /** Fertige Aufgaben, die das Modell noch nicht gesehen hat (für einen Hinweis im nächsten Zug) */
  takeUnreported(): JobView[] {
    const out: JobView[] = [];
    for (const j of this.jobs.values()) {
      if (j.status !== 'running' && !j.reported) {
        j.reported = true;
        out.push(this.view(j));
      }
    }
    return out;
  }
}
