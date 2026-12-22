/** Symbole für Folien: als bearbeitbare Office-Formen, nach Namen oder passend zum Text gewählt. */
import { ICON_PATHS } from './icon-paths.js';

export type IconName = keyof typeof ICON_PATHS;
export const ICON_NAMES = Object.keys(ICON_PATHS) as IconName[];

/** Reihenfolge zählt: Genaueres zuerst */
const WORDS: [RegExp, IconName][] = [
  [/phishing|köder/i, 'phishing'], [/ransom|erpress|totenkopf|schadsoftware|malware|trojan/i, 'skull'], [/virus|viren|infekt/i, 'virus'], [/passw|passphrase/i, 'password'],
  [/zwei-?faktor|2fa|mfa|fingerabdruck|biometr/i, 'fingerprint'], [/backup|sicherungskop|datensicher|hochladen|upload/i, 'backup'], [/verschlüss|gesperrt|sperr|vertraulich|schloss/i, 'lock'], [/zugang|schlüssel|key\b/i, 'key'],
  [/\bki\b|künstliche intelligenz|deepfake|chatbot|roboter|automatis/i, 'robot'], [/schwachstell|\bbugs?\b|fehlersuche/i, 'bug'], [/schutz|sicher|security|abwehr|firewall/i, 'shield'],
  [/shop|laden\b|handel|filiale/i, 'shop'], [/einkauf|bestell|warenkorb/i, 'cart'], [/e-?mail|post\b|nachricht|newsletter/i, 'mail'], [/anruf|telefon|hotline/i, 'phone'], [/handy|smartphone|mobil|\bapps?\b/i, 'mobile'],
  [/update|aktualis|patch|synchron|kreislauf/i, 'sync'], [/warn|gefahr|risik|bedroh|vorsicht|angriff|vorfall/i, 'warning'], [/erste hilfe|notfall|sofort/i, 'firstaid'], [/polizei|recht|gesetz|vertrag|compliance|dsgvo|datenschutz/i, 'law'],
  [/umsatz|gewinn|wachstum|steiger/i, 'growth'], [/euro|kosten|preis|budget|geld|einspar|schaden/i, 'euro'], [/bank|konto/i, 'bank'], [/karte|zahlung/i, 'card'],
  [/team|mitarbeit|kolleg|personal|menschen|bürger|gemeinsam/i, 'team'], [/kund|nutzer|person|benutzer/i, 'user'], [/partner|zusammenarbeit|kooperation/i, 'handshake'], [/schulung|lernen|ausbildung|training|wissen/i, 'education'],
  [/ziel/i, 'target'], [/idee|tipp|innovation|lösung/i, 'idea'], [/start|einführung|launch|gründ/i, 'rocket'], [/termin|kalender|datum|frist/i, 'calendar'], [/zeit|dauer|schnell|stunde|minute/i, 'clock'],
  [/dokument|bericht|formular|antrag/i, 'document'], [/daten|datenbank/i, 'database'], [/cloud/i, 'cloud'], [/internet|online|web|global|weltweit/i, 'globe'], [/wlan|wifi|funk/i, 'wifi'], [/netz|anschluss|schnittstelle|verbind|strom/i, 'connect'],
  [/computer|laptop|rechner|gerät|server|\bit\b/i, 'laptop'], [/analy|statistik|zahlen|auswert/i, 'chart'], [/such|prüf|kontroll|recherche/i, 'search'], [/beobacht|überwach|sicht/i, 'eye'],
  [/umwelt|nachhalt|natur|grün/i, 'leaf'], [/solar|sonne/i, 'sun'], [/energie/i, 'energy'], [/wasser/i, 'water'], [/recycl|abfall/i, 'recycle'], [/auto|fahrzeug|verkehr/i, 'car'], [/liefer|transport|logistik|versand/i, 'truck'], [/reise|flug/i, 'plane'],
  [/gesund|arzt|medizin|pflege|klinik/i, 'health'], [/produkt|paket|lager/i, 'package'], [/produktion|fabrik|industrie|werk\b/i, 'factory'], [/unternehmen|firma|gebäude|stadt|büro/i, 'building'], [/zuhause|wohn|haus/i, 'home'], [/standort|region|\bort\b/i, 'location'],
  [/technik|werkzeug|reparatur|wartung/i, 'tools'], [/prozess|einstell|system/i, 'gear'], [/qualität|zertifi|siegel/i, 'seal'], [/erfolg|gewonnen|preisgekrönt/i, 'trophy'], [/liste|aufgabe|schritte|checkliste|regel/i, 'list'],
  [/frage/i, 'question'], [/gespräch|kommunik|feedback|melden|sprechen/i, 'chat'], [/werbung|marketing|ankündig/i, 'megaphone'], [/identität|ausweis/i, 'identity'], [/betrug|falsch|fake|verbot|nicht /i, 'stop'], [/vorteil|richtig|erledigt/i, 'check'],
];

export const guessIcon = (text: string): IconName | undefined => WORDS.find(([re]) => re.test(text))?.[1];

export function findIcon(name: string | undefined): IconName | undefined {
  if (!name) return undefined;
  const key = name.toLowerCase().trim().replace(/[-_ ]?icon$/, '');
  return key in ICON_PATHS ? (key as IconName) : (ICON_NAMES.find((n) => key.includes(n)) ?? guessIcon(name));
}

/** Pfad als eigene Form (custGeom) */
export function iconGeometry(name: IconName): string {
  const out: string[] = [];
  for (const [, cmd, args] of ICON_PATHS[name].matchAll(/([MLCZ])([^MLCZ]*)/g)) {
    const n = args!.trim().split(/ (?=[-\d])/).map(Number);
    const pts = [];
    for (let i = 0; i + 1 < n.length; i += 2) pts.push(`<a:pt x="${n[i]}" y="${n[i + 1]}"/>`);
    out.push(cmd === 'M' ? `<a:moveTo>${pts[0]}</a:moveTo>` : cmd === 'L' ? `<a:lnTo>${pts[0]}</a:lnTo>` : cmd === 'C' ? `<a:cubicBezTo>${pts.join('')}</a:cubicBezTo>` : '<a:close/>');
  }
  return `<a:custGeom><a:avLst/><a:gdLst/><a:ahLst/><a:cxnLst/><a:rect l="0" t="0" r="r" b="b"/><a:pathLst><a:path w="2560" h="2560">${out.join('')}</a:path></a:pathLst></a:custGeom>`;
}
