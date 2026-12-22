/** Passt ein Text in ein Feld? Rechnet mit den Zeichenbreiten von Montserrat, damit Folien nicht erst im Editor überlaufen. */
/** Zeichenbreiten in Tausendstel der Schriftgröße */
const CHARS = " !\"#$%&'()*+,-./0123456789:;<=>?@ABCDEFGHIJKLMNOPQRSTUVWXYZ[\\]^_`abcdefghijklmnopqrstuvwxyz{|}~ÄÖÜäöüßéèáàç–—„“”‚‘’»«…•·€§°²³×→✓";
const REGULAR = [262,260,373,696,615,829,669,202,329,329,386,575,212,382,212,335,662,361,568,564,661,566,609,589,638,609,212,212,575,575,575,567,1033,717,754,709,826,669,633,773,813,302,501,711,589,955,813,839,718,839,723,615,574,792,698,1111,656,635,651,318,335,318,576,500,600,590,678,563,678,604,339,685,676,269,274,598,269,1061,676,627,678,678,401,488,406,672,542,879,534,542,511,334,294,334,575,717,839,792,590,627,672,668,604,604,590,590,563,500,1000,382,382,382,212,212,212,477,477,647,295,252,792,490,419,430,430,575,600,587];
const BOLD = [283,289,437,720,638,877,728,230,357,358,434,599,262,386,262,392,679,392,590,592,689,595,637,620,660,637,262,262,599,599,599,589,1035,766,765,724,826,671,639,771,808,328,541,740,604,955,808,844,732,844,735,638,618,788,746,1163,714,676,671,368,392,368,600,500,600,617,690,591,692,631,387,700,691,301,307,655,301,1049,691,655,690,690,431,531,435,687,598,937,595,598,543,391,309,391,599,766,844,788,617,655,687,693,631,631,617,617,591,500,1000,498,498,498,262,262,262,568,568,798,358,302,811,522,418,430,430,599,600,587];
const at = new Map([...CHARS].map((c, i) => [c, i]));
/** Zeilenabstand der Schrift */
const LINE = 1.22;
/** Andere Schriften laufen schmaler als Montserrat */
const factor = (font: string) => (/montserrat/i.test(font) ? 1 : /arial|helvetica|verdana|segoe/i.test(font) ? 0.95 : 0.88);

export interface TextBlock {
  text: string;
  size: number;
  bold?: boolean;
  /** Abstand davor in pt */
  before?: number;
  /** Einzug in pt */
  indent?: number;
}

function widthOf(text: string, size: number, bold: boolean | undefined, font: string): number {
  const table = bold ? BOLD : REGULAR;
  let w = 0;
  for (const c of text) w += table[at.get(c) ?? -1] ?? 640;
  return (w / 1000) * size * factor(font);
}

export function countLines(text: string, size: number, width: number, font: string, bold?: boolean): number {
  let lines = 0;
  for (const part of text.split('\n')) {
    let used = 0;
    lines++;
    // Trennstellen: Leerzeichen (geschützte nicht) und nach Bindestrichen
    for (const word of part.split(/(?<=[ \t\-–/])/)) {
      const w = widthOf(word.trimEnd(), size, bold, font);
      if (used && used + w > width) {
        lines++;
        used = 0;
      }
      // Wort länger als die Zeile: der Editor bricht mittendrin um
      if (w > width) lines += Math.ceil(w / width) - 1;
      used += widthOf(word, size, bold, font);
    }
  }
  return lines;
}

/** Breite des längsten Wortes: darunter wird mitten im Wort umgebrochen */
export const longestWord = (text: string, size: number, font: string, bold?: boolean): number => Math.max(0, ...text.split(/[ \t\n\-–/]+/).map((w) => widthOf(w, size, bold, font)));

/** Höhe in pt */
export const textHeight = (blocks: TextBlock[], width: number, font: string): number =>
  blocks.reduce((h, b, i) => h + (i ? (b.before ?? 0) : 0) + countLines(b.text, b.size, width - (b.indent ?? 0), font, b.bold) * b.size * LINE, 0);

/** Kerning und Rundung des Editors: knapp passende Wörter brächen sonst doch um */
const SAFETY = 1.05;

/** Größte Schrift zwischen max und min, mit der alles passt; fits = false, wenn selbst min zu groß ist */
export function fitSize(make: (size: number) => TextBlock[], width: number, height: number, max: number, min: number, font: string): { size: number; fits: boolean } {
  const words = (blocks: TextBlock[], safety: number) => blocks.every((b) => longestWord(b.text, b.size, font, b.bold) * safety <= width - (b.indent ?? 0));
  for (let size = max; size >= min; size--) {
    const blocks = make(size);
    if (textHeight(blocks, width, font) <= height && words(blocks, SAFETY)) return { size, fits: true };
  }
  const least = make(min);
  return { size: min, fits: textHeight(least, width, font) <= height && words(least, 1) };
}

/** **fett** aus Markdown in Läufe auflösen; übrige Auszeichnung fällt weg */
export function inlineRuns(text: string): { text: string; bold: boolean }[] {
  const clean = String(text ?? '').replace(/\r/g, '').replace(/`([^`]+)`/g, '$1').replace(/\[([^\]]+)\]\((?:https?:[^)]+)\)/g, '$1');
  const out = clean.split(/(\*\*[^*]+\*\*)/).filter(Boolean).map((p) => (/^\*\*[^*]+\*\*$/.test(p) ? { text: p.slice(2, -2), bold: true } : { text: p, bold: false }));
  return out.length ? out : [{ text: '', bold: false }];
}
export const plain = (text: string | undefined): string => inlineRuns(text ?? '').map((r) => r.text).join('');
/** Zahl und Einheit bleiben zusammen: „2.220,50 €“ bricht nicht vor dem € um */
export const glue = (text: string): string => text.replace(/(\d) (?=\S{1,4}(\s|$))/g, '$1\u00a0');
