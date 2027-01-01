import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import './index.css';
import App from './App';

const CHUNK_RELOAD_KEY = 'pb:chunk-reload';

// Recover cleanly once when a new deploy invalidates lazy-loaded chunk hashes in an open tab.
window.addEventListener('vite:preloadError', (event) => {
  event.preventDefault();
  let shouldReload = false;
  try {
    if (!sessionStorage.getItem(CHUNK_RELOAD_KEY)) {
      sessionStorage.setItem(CHUNK_RELOAD_KEY, '1');
      shouldReload = true;
    }
  } catch (err) {
    console.warn('Unable to persist chunk reload guard in sessionStorage.', err);
  }
  if (shouldReload) {
    window.location.reload();
  } else {
    const payload = (event as Event & { payload?: unknown }).payload;
    console.error('Failed to load a dynamic application chunk after reload.', payload);
  }
});

window.addEventListener('load', () => {
  try {
    sessionStorage.removeItem(CHUNK_RELOAD_KEY);
  } catch (err) {
    console.warn('Unable to clear chunk reload guard from sessionStorage.', err);
  }
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>
);
