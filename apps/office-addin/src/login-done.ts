import '../../../packages/kreide/css/fonts.css';
import '../../../packages/kreide/css/tokens.css';
/// <reference types="office-js" />
// Wird nach der Anmeldung im Dialog geladen: meldet dem Aufgabenbereich „fertig“.
import './styles.css';

function done() {
  try {
    Office.context.ui.messageParent('login-ok');
  } catch {
    location.replace('/office/');
  }
}

if (typeof Office !== 'undefined') Office.onReady(() => done());
else location.replace('/office/');
