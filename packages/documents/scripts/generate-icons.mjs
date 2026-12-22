/**
 * Erzeugt src/icon-paths.ts aus den Phosphor-Symbolen (MIT): node packages/documents/scripts/generate-icons.mjs
 * PowerPoint kennt keine SVG-Bögen, deshalb werden die Pfade in absolute Linien und Kurven umgerechnet (Raster 0…2560).
 */
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../../..', import.meta.url));
const ICONS = `shield=ShieldCheck lock=LockKey key=Key password=Password mail=EnvelopeSimple phishing=FishSimple bug=Bug virus=Virus warning=Warning robot=Robot brain=Brain
user=User team=UsersThree phone=Phone mobile=DeviceMobile laptop=Laptop globe=Globe cloud=Cloud database=Database shop=Storefront cart=ShoppingCart money=Money euro=CurrencyEur
card=CreditCard bank=Bank building=Buildings factory=Factory truck=Truck home=House chart=ChartBar growth=ChartLineUp pie=ChartPieSlice target=Target trophy=Trophy star=Star heart=Heart
idea=Lightbulb rocket=Rocket gear=Gear tools=Wrench clock=Clock calendar=Calendar check=CheckCircle cross=XCircle question=Question info=Info chat=ChatCircle megaphone=Megaphone
handshake=Handshake document=FileText folder=Folder search=MagnifyingGlass eye=Eye leaf=Leaf sun=Sun energy=Lightning fire=Fire location=MapPin education=GraduationCap book=BookOpen
health=Stethoscope law=Scales skull=Skull fingerprint=Fingerprint sync=ArrowsClockwise backup=CloudArrowUp wifi=WifiHigh camera=Camera microphone=Microphone play=Play like=ThumbsUp
flag=Flag package=Package percent=Percent up=TrendUp down=TrendDown recycle=Recycle car=Car plane=Airplane water=Drop tree=Tree pencil=Pencil list=ListChecks seal=SealCheck
identity=IdentificationCard news=Newspaper puzzle=PuzzlePiece path=Path wait=Hourglass bell=Bell stop=Prohibit connect=PlugsConnected firstaid=FirstAid`.split(/\s+/).map((x) => x.split('='));

const round = (n) => Math.round(n * 10);

/** SVG-Bogen → Kurven (Umrechnung nach SVG 1.1, Anhang F.6) */
function arc(x1, y1, rx, ry, deg, large, sweep, x2, y2) {
  if (!rx || !ry) return [[x1, y1, x2, y2, x2, y2]];
  const phi = (deg * Math.PI) / 180;
  const [c, s] = [Math.cos(phi), Math.sin(phi)];
  const [dx, dy] = [(x1 - x2) / 2, (y1 - y2) / 2];
  const [xp, yp] = [c * dx + s * dy, -s * dx + c * dy];
  const grow = (xp * xp) / (rx * rx) + (yp * yp) / (ry * ry);
  if (grow > 1) [rx, ry] = [rx * Math.sqrt(grow), ry * Math.sqrt(grow)];
  const q = rx * rx * yp * yp + ry * ry * xp * xp;
  const k = (large === sweep ? -1 : 1) * Math.sqrt(Math.max(0, (rx * rx * ry * ry - q) / q));
  const [cxp, cyp] = [(k * rx * yp) / ry, (-k * ry * xp) / rx];
  const [cx, cy] = [c * cxp - s * cyp + (x1 + x2) / 2, s * cxp + c * cyp + (y1 + y2) / 2];
  const a1 = Math.atan2((yp - cyp) / ry, (xp - cxp) / rx);
  let da = Math.atan2((-yp - cyp) / ry, (-xp - cxp) / rx) - a1;
  if (sweep && da < 0) da += 2 * Math.PI;
  if (!sweep && da > 0) da -= 2 * Math.PI;
  const n = Math.max(1, Math.ceil(Math.abs(da) / (Math.PI / 2) - 1e-6));
  const d = da / n;
  const t = (4 / 3) * Math.tan(d / 4);
  const at = (a) => [Math.cos(a), Math.sin(a)];
  const map = (x, y) => [c * rx * x - s * ry * y + cx, s * rx * x + c * ry * y + cy];
  return Array.from({ length: n }, (_, i) => {
    const [u, v] = [at(a1 + i * d), at(a1 + (i + 1) * d)];
    return [...map(u[0] - t * u[1], u[1] + t * u[0]), ...map(v[0] + t * v[1], v[1] - t * v[0]), ...map(v[0], v[1])];
  });
}

function convert(d) {
  const tokens = d.match(/[a-zA-Z]|[-+]?(?:\d*\.\d+|\d+)(?:e[-+]?\d+)?/g);
  let i = 0;
  let cmd = '';
  let [x, y, sx, sy, px, py] = [0, 0, 0, 0, 0, 0];
  let last = '';
  let out = '';
  // Merker der Bögen stehen oft ohne Trennzeichen („01-8“)
  const num = () => Number(tokens[i++]);
  const flag = () => {
    const t = tokens[i];
    if (t.length > 1) {
      tokens[i] = t.slice(1);
      return t[0] === '1';
    }
    i++;
    return t === '1';
  };
  const curve = (a) => ((out += `C${a.map(round).join(' ')}`), ([px, py, x, y] = a.slice(2)));
  while (i < tokens.length) {
    if (/[a-zA-Z]/.test(tokens[i])) cmd = tokens[i++];
    const rel = cmd === cmd.toLowerCase();
    const [ox, oy] = rel ? [x, y] : [0, 0];
    const C = cmd.toUpperCase();
    if (C === 'Z') {
      out += 'Z';
      [x, y] = [sx, sy];
    } else if (C === 'M' || C === 'L') {
      [x, y] = [num() + ox, num() + oy];
      if (C === 'M') [sx, sy] = [x, y];
      out += `${C}${round(x)} ${round(y)}`;
      if (C === 'M') cmd = rel ? 'l' : 'L';
    } else if (C === 'H' || C === 'V') {
      if (C === 'H') x = num() + ox;
      else y = num() + oy;
      out += `L${round(x)} ${round(y)}`;
    } else if (C === 'C') curve([num() + ox, num() + oy, num() + ox, num() + oy, num() + ox, num() + oy]);
    else if (C === 'S') {
      const [a, b] = /[CS]/.test(last) ? [2 * x - px, 2 * y - py] : [x, y];
      curve([a, b, num() + ox, num() + oy, num() + ox, num() + oy]);
    } else if (C === 'A') {
      const [rx, ry, deg] = [num(), num(), num()];
      const [l, s] = [flag(), flag()];
      for (const a of arc(x, y, rx, ry, deg, l, s, num() + ox, num() + oy)) curve(a);
    } else if (C === 'Q') {
      const [a, b, u, v] = [num() + ox, num() + oy, num() + ox, num() + oy];
      curve([x + (2 / 3) * (a - x), y + (2 / 3) * (b - y), u + (2 / 3) * (a - u), v + (2 / 3) * (b - v), u, v]);
    } else throw new Error(`Befehl ${cmd} fehlt`);
    last = C;
  }
  return out;
}

const lines = ICONS.map(([name, file]) => {
  const src = readFileSync(`${root}/node_modules/@phosphor-icons/react/dist/defs/${file}.es.js`, 'utf8');
  const fill = src.slice(src.indexOf('"fill"'), src.indexOf('"light"'));
  const d = [...fill.matchAll(/\bd: "([^"]+)"/g)].map((m) => m[1]);
  if (!d.length) throw new Error(file);
  return `  ${name}: '${d.map(convert).join('')}',`;
});
writeFileSync(`${root}/packages/documents/src/icon-paths.ts`, `/** Erzeugt mit scripts/generate-icons.mjs aus Phosphor Icons (MIT, siehe THIRD-PARTY-NOTICES.md). Raster 2560 × 2560. */\nexport const ICON_PATHS = {\n${lines.join('\n')}\n} as const;\n`);
console.log(`${lines.length} Symbole`);
