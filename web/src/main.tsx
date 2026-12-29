import { lazy, StrictMode, Suspense } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { SessionProvider } from './session';
import { App } from './App';
import { Loading } from './components/ui';
import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/inter/700.css';
import '@fontsource/space-grotesk/500.css';
import '@fontsource/space-grotesk/700.css';
import './styles.css';
import { init as startLanguage } from './i18n.js';

// The admin console is a separate screen set with its own login; shops never download its code.
const AdminApp = lazy(() => import('./admin/AdminApp').then((m) => ({ default: m.AdminApp })));
const isAdmin = window.location.pathname === '/admin' || window.location.pathname.startsWith('/admin/');

// The admin console stays in English.
if (!isAdmin) startLanguage();

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <BrowserRouter>
      {isAdmin ? (
        <Suspense fallback={<Loading label="Opening admin console…" />}>
          <AdminApp />
        </Suspense>
      ) : (
        <SessionProvider>
          <App />
        </SessionProvider>
      )}
    </BrowserRouter>
  </StrictMode>,
);

if ('serviceWorker' in navigator && import.meta.env.PROD) {
  window.addEventListener('load', () => {
    navigator.serviceWorker.register('/sw.js').catch(() => {
      /* app works without it */
    });
  });
}
