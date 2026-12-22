/**
 * Letztes Netz im Prozess. Eine nicht behandelte Ablehnung betrifft eine einzelne Anfrage oder Hintergrundaufgabe:
 * protokollieren und weiterlaufen, damit sie nicht alle Nutzer trifft. Eine nicht gefangene Ausnahme hat dagegen
 * irgendwo mitten im Ablauf abgebrochen; der Zustand ist unklar, also geordnet beenden und neu starten lassen
 * (Docker: restart unless-stopped).
 */
export function installProcessGuards(target: Pick<NodeJS.Process, 'on'>, onFatal: () => void, log: (...args: unknown[]) => void = console.error): void {
  target.on('unhandledRejection', (reason) => log('Nicht behandelte Ablehnung:', reason instanceof Error ? (reason.stack ?? reason.message) : reason));
  target.on('uncaughtException', (err: Error) => {
    log('Nicht gefangene Ausnahme, das Gateway wird beendet:', err.stack ?? err.message);
    onFatal();
  });
}
