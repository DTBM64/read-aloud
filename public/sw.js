// Offline support: keeps the app, the voice model and the voices on the device.
const CACHE = 'read-aloud-v1'; // v2: page always revalidated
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
      const copy = r.clone(); caches.open(CACHE).then((c) => c.put('./', copy)); return r;
    }).catch(() => caches.match('./', { ignoreVary: true })));
    return;
  }
  // everything else (hashed code, model, voices) never changes: cache first
  e.respondWith(caches.match(e.request, { ignoreVary: true }).then((hit) => hit || fetch(e.request).then((r) => {
    if (r.ok) { const copy = r.clone(); caches.open(CACHE).then((c) => c.put(e.request, copy)); }
    return r;
  })));
});
