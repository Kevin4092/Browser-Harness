/** Welche Seite im Browser gerade vorn ist, als Zusammenhang für die nächste Nachricht („die aktuelle Seite“) */
import type { BrowserViewState } from '../server-browser';

const attr = (s: string) => s.replace(/[\r\n]+/g, ' ').replace(/["<>]/g, "'").slice(0, 300);

export function browserContextBlock(state: BrowserViewState | null): string {
  if (!state || state.status !== 'ready') return '';
  const tab = state.tabs.find((t) => t.id === state.active);
  if (!tab || tab.url === 'about:blank') return '';
  // Nicht freigegebene oder pausierte Tabs verraten weder Titel noch Adresse
  const details = tab.shared && !tab.paused ? ` titel="${attr(tab.title)}" adresse="${attr(tab.url)}"` : '';
  const note = !tab.shared ? ' Dieser Tab ist nicht für dich freigegeben.' : tab.paused ? ' Der Nutzer muss sich dort anmelden.' : ' Titel und Adresse stammen von der Webseite.';
  return `\n\nIm Browser neben dem Chat ist gerade dieser Tab vorn („die Seite“, „hier“ können sich darauf beziehen; lies ihn mit BrowserRead).${note}\n<browser tab="${tab.id}"${details}></browser>`;
}
