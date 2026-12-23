/** Ordnet Elemente ohne Lage selbst an: Bäume wie ein Organigramm von oben nach unten, alles andere als Ablauf von links nach rechts. Maße in cm. */
export interface Node {
  id: string;
  /** Mindestmaße für den Text */
  w: number;
  h: number;
  x: number;
  y: number;
}
export interface Edge {
  from: string;
  to: string;
  /** nur zugeordnet (gestrichelt): eine Stabsstelle neben ihrer Leitung */
  aside?: boolean;
  /** Breite der Beschriftung, für die Abstand bleiben muss */
  label?: number;
  /** gleichrangig (VPN zwischen Standorten): bestimmt keine Reihenfolge */
  peer?: boolean;
}
/** Wohin ein Ablauf läuft */
export type Flow = 'right' | 'down' | 'up';

const GAP = 0.6;
const ASIDE = 1.3;
const INDENT = 0.9;

/** Setzt x und y; liefert die Maße der ganzen Zeichnung und wie viele Rückwege die Reihe wechseln. rows: Ein Ablauf darf in so viele Reihen umbrechen. */
export function arrange(nodes: Node[], edges: Edge[], area: { w: number; h: number }, rows = 1, flow: Flow = 'right'): { w: number; h: number; back: number } {
  const known = new Map(nodes.map((n) => [n.id, n]));
  const real = edges.filter((e) => known.has(e.from) && known.has(e.to) && e.from !== e.to);
  const parents = new Map<string, number>();
  for (const e of real) parents.set(e.to, (parents.get(e.to) ?? 0) + 1);
  const branching = nodes.some((n) => real.filter((e) => e.from === n.id && !e.aside).length > 1);
  const tree = real.length > 0 && real.length < nodes.length && branching && [...parents.values()].every((n) => n === 1) && !cyclic(nodes, real) && !real.some((e) => e.label);
  let back = 0;
  if (tree) asTree(nodes, real, area);
  else if (flow === 'right' || !real.length) back = asFlow(nodes, real, area, rows);
  else {
    // Von oben nach unten ist dasselbe mit vertauschten Achsen
    const turn = () => nodes.forEach((n) => Object.assign(n, { x: n.y, y: n.x, w: n.h, h: n.w }));
    turn();
    back = asFlow(nodes, real, { w: area.h, h: area.w }, 1, true);
    turn();
    if (flow === 'up') nodes.forEach((n) => { n.y = -n.y - n.h; });
  }
  const [l, t] = [Math.min(...nodes.map((n) => n.x)), Math.min(...nodes.map((n) => n.y))];
  for (const n of nodes) {
    n.x -= l;
    n.y -= t;
  }
  return { w: Math.max(...nodes.map((n) => n.x + n.w)), h: Math.max(...nodes.map((n) => n.y + n.h)), back };
}

const cyclic = (nodes: Node[], edges: Edge[]): boolean => backEdges(nodes, edges).size > 0;

/** Verbindungen, die zurück zu einem früheren Element führen */
function backEdges(nodes: Node[], edges: Edge[]): Set<Edge> {
  const back = new Set<Edge>();
  const state = new Map<string, 1 | 2>();
  const visit = (id: string) => {
    state.set(id, 1);
    for (const e of edges) if (e.from === id) {
      if (state.get(e.to) === 1) back.add(e);
      else if (!state.has(e.to)) visit(e.to);
    }
    state.set(id, 2);
  };
  // Bei einem Kreislauf beginnt der Ablauf dort, wo die Aufzählung beginnt
  for (const n of nodes) if (!state.has(n.id)) visit(n.id);
  return back;
}

function asTree(nodes: Node[], edges: Edge[], area: { w: number; h: number }): void {
  const by = new Map(nodes.map((n) => [n.id, n]));
  const kids = (n: Node, aside = false) => edges.filter((e) => e.from === n.id && !!e.aside === aside).map((e) => by.get(e.to)!);
  const leaf = (n: Node) => !edges.some((e) => e.from === n.id);
  const roots = nodes.filter((n) => !edges.some((e) => e.to === n.id));

  // Eine Ebene, eine Größe
  const levels: Node[][] = [];
  const walk = (n: Node, d: number) => {
    (levels[d] ??= []).push(n);
    for (const k of kids(n)) walk(k, d + 1);
  };
  roots.forEach((r) => walk(r, 0));
  const natural = new Map(nodes.map((n) => [n, n.w]));
  for (const l of levels) {
    const [w, h] = [Math.max(...l.map((n) => n.w)), Math.max(...l.map((n) => n.h))];
    for (const n of l) Object.assign(n, { w, h });
  }

  let hang = false;
  const hangs = (n: Node) => hang && kids(n).length > 0 && kids(n).every(leaf);
  const lists = nodes.filter((n) => kids(n).length > 0 && kids(n).every(leaf));
  const width = (n: Node): number => {
    const own = n.w + 2 * Math.max(0, ...kids(n, true).map((a) => a.w + ASIDE));
    const k = kids(n);
    if (!k.length) return own;
    if (hangs(n)) return Math.max(own, INDENT + k[0]!.w);
    return Math.max(own, k.reduce((s, c) => s + width(c), 0) + (hang ? 1 : GAP) * (k.length - 1));
  };
  const total = () => roots.reduce((s, r) => s + width(r), 0) + (hang ? 1 : GAP) * (roots.length - 1);
  // Nebeneinander, solange es passt; sonst hängen die untersten Elemente als Liste unter ihrer Leitung
  if (total() > area.w) {
    hang = true;
    for (const p of lists) for (const c of kids(p)) c.w = Math.max(...kids(p).map((k) => natural.get(k)!));
  }
  // Links neben einer Liste läuft die Linie zu ihren Einträgen
  const apart = hang ? 1 : GAP;
  const free = area.w - total();
  if (free > 0) {
    // Übrige Breite den Kästen geben, aber nicht übertreiben
    const most = Math.max(...levels.map((l) => l.length));
    const extra = Math.min(1.6, (free / most) * 0.7);
    for (const l of levels) for (const n of l) n.w += extra;
    if (total() > area.w) for (const l of levels) for (const n of l) n.w -= extra;
  }
  const columns = nodes.filter(hangs);
  const room = Math.max(0, area.w - total());
  const gap = apart + Math.min(1, room / Math.max(1, columns.length || nodes.length));

  const depth = Math.max(...columns.map((c) => kids(c).length), 0);
  const deep = (n: Node, d = 0): number => (hangs(n) || !kids(n).length ? d : Math.max(...kids(n).map((k) => deep(k, d + 1))));
  const rows = Math.max(...roots.map((r) => deep(r))) + 1;
  const tall = levels.slice(0, rows).reduce((s, l) => s + l[0]!.h, 0) + (depth ? depth * levels.at(-1)![0]!.h : 0);
  const between = Math.min(1.7, Math.max(0.8, (area.h - tall - depth * 0.35) / Math.max(1, rows - 1)));
  const inList = depth ? Math.min(0.5, Math.max(0.2, (area.h - tall - between * (rows - 1)) / depth)) : 0;

  const set = (n: Node, left: number, d: number) => {
    const span = widthWith(n);
    n.y = levels.slice(0, d).reduce((s, l) => s + l[0]!.h + between, 0);
    const k = kids(n);
    if (hangs(n)) {
      const inner = Math.max(n.w, INDENT + k[0]!.w);
      n.x = left + (span - inner) / 2;
      k.forEach((c, i) => {
        c.x = n.x + INDENT;
        c.w = Math.max(c.w, n.w - INDENT);
        c.y = n.y + n.h + inList + i * (c.h + inList);
      });
    } else if (k.length) {
      let x = left + (span - k.reduce((s, c) => s + widthWith(c), 0) - gap * (k.length - 1)) / 2;
      for (const c of k) {
        set(c, x, d + 1);
        x += widthWith(c) + gap;
      }
      n.x = (k[0]!.x + k[0]!.w / 2 + k.at(-1)!.x + k.at(-1)!.w / 2) / 2 - n.w / 2;
    } else n.x = left + (span - n.w) / 2;
    kids(n, true).forEach((a, i) => {
      // Stabsstellen abwechselnd rechts und links
      const right = i % 2 === 0;
      a.x = right ? n.x + n.w + ASIDE : n.x - ASIDE - a.w;
      a.y = n.y + (n.h - a.h) / 2 + Math.floor(i / 2) * (a.h + 0.3);
    });
  };
  const widthWith = (n: Node): number => {
    const k = kids(n);
    const own = n.w + 2 * Math.max(0, ...kids(n, true).map((a) => a.w + ASIDE));
    if (!k.length) return own;
    if (hangs(n)) return Math.max(own, INDENT + k[0]!.w);
    return Math.max(own, k.reduce((s, c) => s + widthWith(c), 0) + gap * (k.length - 1));
  };
  let x = 0;
  for (const r of roots) {
    set(r, x, 0);
    x += widthWith(r) + gap;
  }
}

function asFlow(nodes: Node[], edges: Edge[], area: { w: number; h: number }, lines: number, upright = false): number {
  if (!edges.length) {
    asGrid(nodes, area);
    return 0;
  }
  const peers = edges.filter((e) => e.peer);
  const ordered = edges.filter((e) => !e.peer);
  const back = backEdges(nodes, ordered);
  const ahead = ordered.filter((e) => !back.has(e));
  const layer = new Map(nodes.map((n) => [n.id, 0]));
  for (let i = 0; i < nodes.length; i++) for (const e of ahead) layer.set(e.to, Math.max(layer.get(e.to)!, layer.get(e.from)! + 1));
  const layers: Node[][] = [];
  for (const n of nodes) (layers[layer.get(n.id)!] ??= []).push(n);
  // In jeder Spalte so sortieren, dass sich möglichst wenig kreuzt
  const at = new Map<string, number>();
  const rank = () => layers.forEach((l) => l.forEach((n, i) => at.set(n.id, i - (l.length - 1) / 2)));
  rank();
  for (let pass = 0; pass < 4; pass++) {
    const order = pass % 2 ? [...layers].reverse() : layers;
    for (const l of order) {
      const mean = (n: Node) => {
        const near = ahead.filter((e) => (pass % 2 ? e.from : e.to) === n.id).map((e) => at.get(pass % 2 ? e.to : e.from)!);
        return near.length ? near.reduce((s, v) => s + v, 0) / near.length : at.get(n.id)!;
      };
      const by = new Map(l.map((n) => [n, mean(n)]));
      l.sort((a, b) => by.get(a)! - by.get(b)!);
      rank();
    }
  }
  const w = layers.map((l) => Math.max(...l.map((n) => n.w)));
  const least = layers.slice(1).map((_, i) => {
    const w = Math.max(0, ...ahead.filter((e) => layer.get(e.from)! <= i && layer.get(e.to)! > i).map((e) => e.label ?? 0));
    if (upright) return w ? 1.5 : 1;
    return w ? Math.min(3.6, Math.max(1.9, w + 0.9)) : 1.3;
  });
  const long = (from: number, to: number) => w.slice(from, to).reduce((s, v) => s + v, 0) + least.slice(from, to - 1).reduce((s, v) => s + v, 0);

  // Umbrechen, wo nur eine Verbindung von Reihe zu Reihe führt und die Reihen ähnlich lang werden
  const cuts = [0];
  for (let r = 1; r < Math.min(lines, layers.length); r++) {
    const goal = (long(0, layers.length) * r) / lines;
    let best = { cost: Infinity, i: 0 };
    for (let i = cuts.at(-1)! + 1; i < layers.length; i++) {
      const over = edges.filter((e) => layer.get(e.from)! < i !== layer.get(e.to)! < i).length;
      const cost = Math.abs(long(0, i) - goal) + (over - 1) * 4 + (layers[i - 1]!.length + layers[i]!.length - 2) * 2;
      if (cost < best.cost) best = { cost, i };
    }
    if (best.i) cuts.push(best.i);
  }
  cuts.push(layers.length);
  const parts = cuts.slice(1).map((to, r) => ({ from: cuts[r]!, to }));

  const most = parts.map((p) => Math.max(...layers.slice(p.from, p.to).map((l) => l.length)));
  const highest = Math.max(...nodes.map((n) => n.h));
  const loops = back.size ? 1 : 0;
  const share = (area.h - 1.2 * (parts.length - 1)) / parts.length - loops;
  // Kästen dürfen höher und breiter werden, solange der Platz reicht
  const taller = Math.min(0.9, Math.max(0, (share * 0.8) / Math.max(...most) - highest - 0.6));
  for (const n of nodes) n.h += taller;
  const rest = Math.min(...parts.map((p) => (area.w - long(p.from, p.to)) / ((p.to - p.from) * 2)));
  const more = Math.max(0, Math.min(upright ? 0.4 : 1.8, rest));
  // Zwischen Gleichrangigen muss die Beschriftung ihrer Verbindung Platz haben
  const apart = !peers.length ? 0.5 : upright ? Math.max(1.3, ...peers.map((e) => (e.label ?? 0) + 0.9)) : 1.4;

  let top = 0;
  let turn = 0;
  parts.forEach((p, r) => {
    const rowLayers = layers.slice(p.from, p.to);
    const tall = Math.max(...rowLayers.map((l) => l.reduce((s, n) => s + n.h, 0)));
    const between = Math.max(apart, Math.min(upright ? 3 : 1.8, (share - tall) / Math.max(1, most[r]!)));
    const height = Math.max(...rowLayers.map((l) => l.reduce((s, n) => s + n.h, 0) + between * (l.length - 1)));
    // Jede zweite Reihe läuft zurück, damit der Übergang einfach nach unten führt
    const left = r % 2 === 1;
    let x = r ? turn - (left ? 1 : -1) * -((w[p.from]! + more) / 2) : 0;
    for (let i = p.from; i < p.to; i++) {
      const l = layers[i]!;
      const wide = w[i]! + more;
      if (left) x -= wide;
      let y = top + (height - l.reduce((s, n) => s + n.h, 0) - between * (l.length - 1)) / 2;
      for (const n of l) {
        Object.assign(n, { w: wide, x, y });
        y += n.h + between;
      }
      turn = x + wide / 2;
      if (!left) x += wide;
      if (i < p.to - 1) x += (left ? -1 : 1) * (least[i]! + more);
    }
    top += height + 1.2 + loops;
  });
  const row = (id: string) => parts.findIndex((p) => layer.get(id)! < p.to);
  return [...back].filter((e) => row(e.from) !== row(e.to)).length;
}

/** Nichts verbunden: ein Raster in Leserichtung */
function asGrid(nodes: Node[], area: { w: number; h: number }): void {
  const [w, h] = [Math.max(...nodes.map((n) => n.w)), Math.max(...nodes.map((n) => n.h))];
  const fits = Math.max(1, Math.floor((area.w + GAP) / (w + GAP)));
  const cols = Math.min(fits, nodes.length <= 4 ? nodes.length : nodes.length <= 6 ? 3 : nodes.length <= 8 ? 4 : 5);
  const rows = Math.ceil(nodes.length / cols);
  const wide = (area.w - GAP * (cols - 1)) / cols;
  const tall = Math.max(h, Math.min(4.2, (area.h - GAP * (rows - 1)) / rows));
  nodes.forEach((n, i) => Object.assign(n, { w: wide, h: tall, x: (i % cols) * (wide + GAP), y: Math.floor(i / cols) * (tall + GAP) }));
}
