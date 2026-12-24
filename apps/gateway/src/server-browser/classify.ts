/**
 * Welche Aktionen des Agenten immer eine Rückfrage brauchen. Grundlage ist, was wirklich auf der Seite
 * steht (Beschriftung, Art des Elements), nicht die Angabe des Modells. Im Zweifel wird gefragt.
 */

/** Ergebnis von describe() im Seitenskript */
export interface ElementInfo {
  tag: string;
  role: string;
  type: string;
  name: string;
  labels: string[];
  inForm: boolean;
  search: boolean;
  submit: boolean;
  href: string;
  editable: 'rich' | 'plain' | null;
  multiline: boolean;
  secret: string | null;
  disabled: boolean;
  readOnly: boolean;
  dialog: string | null;
  foreign?: boolean;
  /** Nur bei focusInfo: Kennzeichen genau dieses Knotens */
  focus?: string;
}

const words = (list: string) => new RegExp(`(?<![\\p{L}])(?:${list})(?![\\p{L}])`, 'iu');

/** Absenden, veröffentlichen, speichern, löschen, senden, kaufen, bestätigen und Verwandtes, deutsch und englisch */
const CRITICAL = words(
  [
    'absend\\p{L}*', 'abschick\\p{L}*', 'abgeschickt', 'senden?', 'sende', 'send', 'submit\\p{L}*', 'übermittel\\p{L}*', 'einreich\\p{L}*',
    'veröffentlich\\p{L}*', 'publish\\p{L}*', 'post(en)?', 'speicher\\p{L}*', 'gespeichert', 'save[sd]?', 'sichern',
    'lösch\\p{L}*', 'entfern\\p{L}*', 'delete\\p{L}*', 'remove\\p{L}*', 'destroy', 'discard\\p{L}*', 'verwerf\\p{L}*', 'trash', 'papierkorb', 'leeren', 'purge',
    'kauf\\p{L}*', 'jetzt kaufen', 'buy', 'bestell\\p{L}*', 'order', 'purchase', 'checkout', 'zur kasse', 'bezahl\\p{L}*', 'zahlen', 'pay(ment)?', 'überweis\\p{L}*', 'transfer', 'buchen', 'buche', 'book(en)?',
    'bestätig\\p{L}*', 'confirm\\p{L}*', 'akzeptier\\p{L}*', 'accept\\p{L}*', 'zustimm\\p{L}*', 'stimme zu', 'agree', 'genehmig\\p{L}*', 'approve\\p{L}*', 'ablehn\\p{L}*', 'reject\\p{L}*', 'decline',
    'freigeb\\p{L}*', 'freigabe', 'teilen', 'share', 'einlad\\p{L}*', 'invite', 'kündig\\p{L}*', 'storni\\p{L}*', 'abonnier\\p{L}*', 'subscribe', 'unsubscribe',
    'aktualisieren', 'update', 'übernehmen', 'apply', 'anwenden', 'antworten', 'reply', 'kommentieren', 'überschreib\\p{L}*', 'zurücksetzen', 'reset', 'wiederherstellen', 'revert',
    'abschließen', 'fertigstellen', 'finish', 'done', 'merge', 'deploy', 'archivier\\p{L}*', 'archive', 'deaktivier\\p{L}*', 'disable', 'sperren', 'abmelden', 'log ?out', 'sign ?out',
    'ok', 'okay', 'ja', 'yes',
  ].join('|'),
);
/** Knöpfe, die auf Englisch etwas anlegen oder auslösen; bei Verweisen wäre das meist nur eine Seite */
const ACTION_EN = words('create\\p{L}*|add|insert|register|sign ?up|enroll|join|run|execute|start|launch|trigger|assign|export|import|upload|request|claim|generate|install|uninstall|enable|activate|complete|resolve|close|proceed|issue|convert|move|rename|duplicate|clone');
/**
 * Deutsche Knöpfe heißen fast immer wie das, was sie tun („Beantragen“, „Urlaub einplanen“). Eine Liste aller wirksamen Verben
 * gibt es nicht, deshalb umgekehrt: Diese Verben sind harmlos, bei jedem anderen wird gefragt.
 */
const HARMLESS_VERB = new Set(
  ('öffnen anzeigen zeigen ansehen anschauen einblenden ausblenden aufklappen zuklappen einklappen ausklappen erweitern reduzieren verkleinern vergrößern minimieren maximieren zoomen ' +
    'suchen durchsuchen finden filtern sortieren gruppieren bearbeiten ändern lesen weiterlesen laden herunterladen nachladen neuladen blättern scrollen abbrechen wählen auswählen abwählen vergleichen wechseln umschalten springen gehen kopieren markieren drehen ' +
    'einfügen formatieren vorlesen erfahren').split(' '),
);
/** Zeichen, die auf Knöpfen nur die Ansicht steuern */
const HARMLESS_SYMBOL = /^[\s\d‹›«»<>←→↑↓▲▼▴▾◀▶△▽⌄⌃×✕✖✗…⋯⋮·•☰≡+\-–−?ℹ🔍🔎()/.,:%]*$/u;

/** Klingt der Knopf nach einer Wirkung, auch wenn kein Wort der festen Liste vorkommt? */
function actionLabel(labels: string[], inDialog: boolean): string | null {
  return (
    labels.find((l) => {
      if (ACTION_EN.test(l) && !(inDialog && /^close$/i.test(l.trim()))) return true;
      const last = l.toLowerCase().match(/\p{L}+/gu)?.at(-1) ?? '';
      if (last === 'schließen') return !inDialog;
      return last.length > 4 && /(?:en|ern|eln)$/.test(last) && !/(?:ungen|ionen|heiten|keiten|schaften)$/.test(last) && !HARMLESS_VERB.has(last);
    }) ?? null
  );
}

/** In einem Dialog bestätigen auch harmlos klingende Knöpfe */
const AFFIRM = words('weiter|fortfahren|continue|proceed|verstanden|durchführen|ausführen|run|start(en)?');

export function criticalLabel(labels: string[]): string | null {
  return labels.find((l) => CRITICAL.test(l)) ?? null;
}

const describeRole: Record<string, string> = { button: 'Knopf', link: 'Verweis', checkbox: 'Kästchen', radio: 'Auswahlpunkt', tab: 'Reiter', menuitem: 'Menüpunkt', option: 'Eintrag', textbox: 'Feld', searchbox: 'Suchfeld', editor: 'Editor', auswahl: 'Auswahlfeld', combobox: 'Auswahlfeld', datei: 'Dateifeld' };

export function elementLabel(i: ElementInfo): string {
  // Die Beschriftung bestimmt die Seite, und sie steht in Meldungen außerhalb des Rahmens: keine Rahmen-Marken
  const name = i.name?.replace(/[\s<>]+/g, ' ').trim().slice(0, 80);
  return `${describeRole[i.role] ?? 'Element'}${name ? ` „${name}“` : ' ohne Beschriftung'}`;
}

/** Grund für die Rückfrage oder null */
export function clickReason(i: ElementInfo): string | null {
  if (i.foreign) return 'Der Klick ginge in eingebetteten Inhalt, den ich nicht prüfen kann.';
  if (i.submit && !(i.search && !criticalLabel(i.labels))) return 'Das schickt ein Formular ab.';
  const hit = criticalLabel(i.labels);
  // Textfelder werden angeklickt, um hineinzuschreiben; ihre Beschriftung löst nichts aus
  const field = !!i.editable || i.role === 'auswahl' || i.role === 'combobox';
  if (hit && !field) return `Die Beschriftung „${hit.slice(0, 80)}“ klingt nach Speichern, Senden, Löschen oder Bestätigen.`;
  if (i.role === 'button' || i.role === 'klickbar') {
    const action = actionLabel(i.labels, !!i.dialog);
    if (action) return `Die Beschriftung „${action.slice(0, 80)}“ klingt, als würde der Klick etwas auslösen.`;
  }
  if (i.role === 'switch') return 'Ein Schalter wirkt meist sofort.';
  if (i.dialog && i.labels.some((l) => AFFIRM.test(l))) return `Das bestätigt den Dialog „${i.dialog}“.`;
  const symbol = i.labels.length > 0 && i.labels.every((l) => !/\p{L}/u.test(l) && !HARMLESS_SYMBOL.test(l));
  if (symbol && !field) return `Der Knopf zeigt nur ein Symbol („${i.name.slice(0, 20)}“), ich kann nicht sagen, was er auslöst.`;
  if (!i.name && !field && !['checkbox', 'radio'].includes(i.role)) return 'Das Element hat keine Beschriftung, ich kann nicht sagen, was es auslöst.';
  return null;
}

export interface KeyPress {
  key: string;
  ctrl: boolean;
  alt: boolean;
  shift: boolean;
}

const HARMLESS_CTRL = new Set(['a', 'c', 'x', 'v', 'z', 'y', 'b', 'i', 'u', 'f']);
const NAVIGATION = new Set(['Tab', 'Escape', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown']);

export function keyReason(k: KeyPress, focus: ElementInfo | null): string | null {
  if (focus?.foreign) return 'Der Fokus liegt in eingebettetem Inhalt, den ich nicht prüfen kann.';
  if (k.ctrl) {
    if (k.key === 'Enter' || k.key.toLowerCase() === 's') return 'Diese Tastenkombination sendet oder speichert meist.';
    if (HARMLESS_CTRL.has(k.key.toLowerCase()) || NAVIGATION.has(k.key)) return null;
    return 'Ich weiß nicht, was diese Tastenkombination auf der Seite auslöst.';
  }
  // Zurück und vor im Verlauf
  if (k.alt && !k.shift && (k.key === 'ArrowLeft' || k.key === 'ArrowRight')) return null;
  if (k.alt) return 'Ich weiß nicht, was diese Tastenkombination auf der Seite auslöst.';
  if (k.key === 'Enter') {
    if (focus && focus.search && focus.editable) return null;
    return focus?.inForm ? 'Die Eingabetaste schickt das Formular ab.' : 'Die Eingabetaste sendet oder bestätigt auf vielen Seiten.';
  }
  if (k.key === ' ' || k.key === 'Space') {
    if (!focus) return null;
    return focus.editable ? null : clickReason(focus);
  }
  if (k.key === 'Delete' || k.key === 'Backspace') return focus?.editable ? null : 'Außerhalb eines Textfelds löscht diese Taste oft Einträge.';
  if (NAVIGATION.has(k.key)) return null;
  return 'Ich weiß nicht, was diese Taste auf der Seite auslöst.';
}

const RISKY_URL = /(?:^|[/?&=._-])(delete|remove|destroy|trash|purge|loeschen|logout|signout|abmelden|approve|confirm|publish|send|submit|unsubscribe|cancel)(?:$|[/?&=._-])/i;

/** Aufrufe, die in internen Anwendungen mit der Anmeldung des Nutzers etwas auslösen könnten */
export function urlReason(url: URL): string | null {
  return RISKY_URL.test(`${url.pathname}${url.search}`) ? 'Die Adresse klingt, als würde ihr Aufruf etwas auslösen (löschen, senden, bestätigen …).' : null;
}
