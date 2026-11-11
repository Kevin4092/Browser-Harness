/** Minimale Prometheus-Metriken (Textformat). Keine Nutzerkennungen in Labels. */
type Labels = Record<string, string>;

function key(labels: Labels): string {
  return Object.keys(labels)
    .sort()
    .map((k) => `${k}="${String(labels[k]).replace(/\\/g, '\\\\').replace(/"/g, '\\"').replace(/\n/g, '\\n')}"`)
    .join(',');
}

const BUCKETS = [0.05, 0.25, 1, 5, 15, 60, 180, 600];

export class Metrics {
  private counters = new Map<string, { help: string; values: Map<string, number> }>();
  private hist = new Map<string, { help: string; sum: number; count: number; buckets: number[] }>();
  private gauges = new Map<string, { help: string; fn: () => number }>();

  inc(name: string, help: string, labels: Labels = {}, by = 1): void {
    let c = this.counters.get(name);
    if (!c) this.counters.set(name, (c = { help, values: new Map() }));
    const k = key(labels);
    c.values.set(k, (c.values.get(k) ?? 0) + by);
  }

  gauge(name: string, help: string, fn: () => number): void {
    this.gauges.set(name, { help, fn });
  }

  observe(name: string, help: string, seconds: number): void {
    let h = this.hist.get(name);
    if (!h) this.hist.set(name, (h = { help, sum: 0, count: 0, buckets: BUCKETS.map(() => 0) }));
    h.sum += seconds;
    h.count++;
    BUCKETS.forEach((b, i) => {
      if (seconds <= b) h!.buckets[i]!++;
    });
  }

  render(): string {
    const out: string[] = [];
    for (const [name, c] of this.counters) {
      out.push(`# HELP ${name} ${c.help}`, `# TYPE ${name} counter`);
      for (const [k, v] of c.values) out.push(`${name}${k ? `{${k}}` : ''} ${v}`);
    }
    for (const [name, g] of this.gauges) {
      out.push(`# HELP ${name} ${g.help}`, `# TYPE ${name} gauge`, `${name} ${g.fn()}`);
    }
    for (const [name, h] of this.hist) {
      out.push(`# HELP ${name} ${h.help}`, `# TYPE ${name} histogram`);
      BUCKETS.forEach((b, i) => out.push(`${name}_bucket{le="${b}"} ${h.buckets[i]}`));
      out.push(`${name}_bucket{le="+Inf"} ${h.count}`, `${name}_sum ${h.sum}`, `${name}_count ${h.count}`);
    }
    return out.join('\n') + '\n';
  }
}
