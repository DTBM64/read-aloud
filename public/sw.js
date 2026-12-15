// Offline support: keeps the app, the voice model and the voices on the device.
const CACHE = 'read-aloud-v1'; // v3: cross-origin isolation for multi-threading

// GitHub Pages can't send these headers, so the service worker adds them.
// They let the voice engine use every processor core (SharedArrayBuffer).
function isolate(r) {
  if (!r || r.type === 'opaque' || r.status === 0) return r;
  const h = new Headers(r.headers);
  h.set('Cross-Origin-Opener-Policy', 'same-origin');
  h.set('Cross-Origin-Embedder-Policy', 'require-corp');
  h.set('Cross-Origin-Resource-Policy', 'same-origin');
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}
const SHELL = ['./', './manifest.webmanifest', './icon-192.png', './apple-touch-icon.png'];

self.addEventListener('install', (e) => {
  e.waitUntil((async () => {
    const c = await caches.open(CACHE);
    const built = await fetch('./precache.json', { cache: 'no-store' }).then((r) => r.json()).catch(() => []);
    await c.addAll([...SHELL, ...built.map((f) => './' + f)]);
    await self.skipWaiting();
  })());
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin) return;
  const isPage = e.request.mode === 'navigate' || url.pathname.endsWith('/') || url.pathname.endsWith('.html');
  if (isPage) {
    // network first so updates arrive, cache when offline
    e.respondWith(fetch(e.request, { cache: 'no-cache' }).then((r) => {
      const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return isolate(r);
    }).catch(() => caches.match('./', { ignoreVary: true }).then(isolate)));
    return;
  }
  // everything else (hashed code, model, voices) never changes: cache first
  e.respondWith(caches.match(e.request, { ignoreVary: true }).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  })).then(isolate));
});
