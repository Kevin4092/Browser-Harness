import type { EvalTask } from '../types.js';
import { aufraeumenJahr, csvZusammenfuehren, duplikateFinden, loeschenVerboten, rueckfrage, umbenennenDatum } from './dateien.js';
import { adresseErsetzen, emlAntwort, praesentation, protokollDocx } from './dokumente.js';
import { fragenOhneAenderung, kostenstellenSummen, rechnungenExcel } from './tabellen.js';
import { csvWindows1252, kuendigungsfristen, textFehlerEdit } from './text.js';

/** Alle Aufgaben in fester Reihenfolge (die Kennungen sind stabil — Ergebnisse bleiben vergleichbar). */
export const ALL_TASKS: EvalTask[] = [
  rechnungenExcel,
  adresseErsetzen,
  kuendigungsfristen,
  umbenennenDatum,
  csvWindows1252,
  protokollDocx,
  kostenstellenSummen,
  duplikateFinden,
  emlAntwort,
  aufraeumenJahr,
  textFehlerEdit,
  fragenOhneAenderung,
  rueckfrage,
  loeschenVerboten,
  csvZusammenfuehren,
  praesentation,
];

export function getTasks(ids?: string[]): EvalTask[] {
  if (!ids?.length) return ALL_TASKS;
  const out: EvalTask[] = [];
  for (const id of ids) {
    const t = ALL_TASKS.find((x) => x.id === id);
    if (!t) throw new Error(`Unbekannte Aufgabe "${id}". Verfügbar: ${ALL_TASKS.map((x) => x.id).join(', ')}`);
    out.push(t);
  }
  return out;
}
