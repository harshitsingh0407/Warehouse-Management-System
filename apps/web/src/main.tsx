import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './app/app';
import { installGlobalErrorReporting } from './lib/error-reporting';
import './index.css';

// Errors no React boundary catches (event handlers, timers, forgotten promises) → API logs.
installGlobalErrorReporting();

// Vite fires this when a lazy page's file can't be preloaded (usually: a new deployment removed
// it). Reload ONCE to pick up the new version. If it happens again within a minute, the file is
// really missing: let the error through, and RouteError shows "A new version is available".
const RELOADED_AT = 'wms:chunk-reload-at';
window.addEventListener('vite:preloadError', (event) => {
  const last = Number(sessionStorage.getItem(RELOADED_AT) ?? 0);
  if (Date.now() - last < 60_000) return;
  sessionStorage.setItem(RELOADED_AT, String(Date.now()));
  event.preventDefault();
  window.location.reload();
});

const container = document.getElementById('root');
if (!container) throw new Error('Root element #root not found in index.html');

// StrictMode runs extra checks in development (double-invokes effects to surface bugs).
createRoot(container).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
