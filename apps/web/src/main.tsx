import '../../../packages/kreide/css/fonts.css';
import '../../../packages/kreide/css/tokens.css';
import '@fontsource-variable/jetbrains-mono';
import './styles/tokens.css';
import './styles/base.css';
import './styles/layout.css';
import './styles/chat.css';
import './styles/panels.css';
import './styles/pages.css';
import './styles/feature-anhang.css';
import './styles/feature-dienste.css';
import './styles/feature-browser.css';
import './styles/feature-druck.css';
import './styles/feature-kontingent.css';
import './styles/feature-live.css';
import './styles/feature-seitenbereich.css';
import './styles/feature-palette.css';
import './styles/feature-recherche.css';
import './styles/feature-rueckmeldung.css';
import './styles/feature-weitergeben.css';
import './styles/feature-rundgang.css';
import './styles/feature-wissen-hochladen.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { app } from './state/app';
import { App } from './views/App';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

void app.boot();

if (import.meta.env.PROD && 'serviceWorker' in navigator) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => undefined);
  });
}

// Für Vorführungen und automatisierte Tests
(window as unknown as { __bh: typeof app }).__bh = app;
