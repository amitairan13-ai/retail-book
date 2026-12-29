// Service worker: lets the app install on phones/tablets and open the billing screen with no
// internet. It never caches /api, so money and stock always come live from the server; bills made
// offline are kept by the app itself (IndexedDB) and uploaded later.
const CACHE = 'retail-book-shell-v3';

// Cache the page and every built file it loads, so the very first visit already works offline.
async function cacheShell() {
  const c = await caches.open(CACHE);
  const res = await fetch('/', { cache: 'no-store' });
  if (!res.ok) return;
  const html = await res.clone().text();
  await c.put('/', res);
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
  await Promise.all(
    ['/icon.svg', '/manifest.webmanifest', ...assets].map((u) =>
      fetch(u).then((r) => (r.ok ? c.put(u, r) : undefined)).catch(() => undefined),
    ),
  );
}

self.addEventListener('install', (e) => {
  e.waitUntil(cacheShell().catch(() => undefined).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

function withTimeout(promise, ms) {
  return new Promise((resolve, reject) => {
    const t = setTimeout(() => reject(new Error('timeout')), ms);
    promise.then((v) => { clearTimeout(t); resolve(v); }, (err) => { clearTimeout(t); reject(err); });
  });
}

self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  if (e.request.mode === 'navigate') {
    // Network first for pages, so a new version shows at once. Weak or no internet: the saved
    // page after 5 seconds at most, so the counter is never stuck on a blank screen.
    e.respondWith(
      withTimeout(fetch(e.request), 5000)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put('/', copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match('/').then((hit) => hit || fetch(e.request))),
    );
    return;
  }
  if (url.pathname.startsWith('/i18n/')) {
    // Language files: the newest one when online, the saved copy when not.
    e.respondWith(
      withTimeout(fetch(e.request), 5000)
        .then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(url.pathname, copy)).catch(() => undefined);
          }
          return res;
        })
        .catch(() => caches.match(url.pathname).then((hit) => hit || Response.error())),
    );
    return;
  }
  if (url.pathname.startsWith('/assets/') || url.pathname === '/icon.svg' || url.pathname === '/manifest.webmanifest') {
    // Built files have content hashes in their names, so caching them forever is safe.
    e.respondWith(
      caches.match(e.request).then(
        (hit) => hit || fetch(e.request).then((res) => {
          if (res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(e.request, copy)).catch(() => undefined);
          }
          return res;
        }),
      ),
    );
  }
});
