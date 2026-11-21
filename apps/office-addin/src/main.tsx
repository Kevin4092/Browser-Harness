import '../../../packages/kreide/css/fonts.css';
import '../../../packages/kreide/css/tokens.css';
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { waitForOffice } from './boot.js';
import './styles.css';

waitForOffice().then(() => {
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
