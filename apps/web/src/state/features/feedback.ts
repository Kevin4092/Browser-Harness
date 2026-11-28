/**
 * Rückmeldung zu Antworten: Nutzlast bauen (ohne Häkchen kein Text), lokale Merkliste der Wertungen.
 * Rumpf aus AP0 – die Umsetzung folgt in AP4. Senden über app.gateway.feedback(…).
 */
import type { FeedbackBody } from '@bh/model-client';

export async function sendFeedback(_body: FeedbackBody): Promise<void> {
  throw new Error('Rückmeldungen sind noch nicht verfügbar.');
}
