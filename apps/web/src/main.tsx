import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
// Designer controls must remain visible on isolated clinical networks.
import '@fortawesome/fontawesome-free/css/fontawesome.min.css';
import '@fortawesome/fontawesome-free/css/solid.min.css';
import '@fortawesome/fontawesome-free/css/regular.min.css';
import './index.css';
import { API_ORIGIN } from './integration/apiBaseUrl.ts';
import { loadLanguage } from './integration/language.ts';
import { createSessionFetch } from './integration/sessionFetch.ts';

// The API runs on a different local origin in development (port 3001). Native
// fetch therefore omits the HttpOnly Forms session cookie unless each call
// specifies credentials. That rule, and what happens when the session ended,
// is kept in one place for all Forms API calls.
window.fetch = createSessionFetch(window.fetch.bind(window), new URL(API_ORIGIN, window.location.origin).origin, window.location.origin);

// The app comes after the language: its files read their texts while they are loaded.
void loadLanguage().then(async () => {
  const { default: App } = await import('./App.tsx');
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
});
