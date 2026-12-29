// Bunnys service worker — bump CACHE_VERSION on every release so old
// caches are pruned on activate and players never run a stale build.
const CACHE_VERSION = 'v2';
const CACHE = 'bunnys-' + CACHE_VERSION;
const MAX_ENTRIES = 64; // runtime cache cap; oldest entries pruned past this
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.webp',
  './assets/three.min.js',
  './assets/models/bunny.glb'
];

self.addEventListener('install', (e) => {
  e.waitUntil(
    caches.open(CACHE)
      .then((c) => c.addAll(PRECACHE))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => pruneCache())
      .then(() => self.clients.claim())
  );
});

// Keep the runtime cache bounded: Cache Storage keys come back in
// insertion order, so drop from the front (oldest) past the cap.
async function pruneCache() {
  const cache = await caches.open(CACHE);
  const keys = await cache.keys();
  const excess = keys.length - MAX_ENTRIES;
  for (let i = 0; i < excess; i++) await cache.delete(keys[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return; // never cache cross-origin
  if (req.headers.has('range')) return; // audio seeking: let the network handle partials

  // Navigations: network-first so a new deploy shows immediately, with
  // the cached page as the offline fallback. ONLY navigations may fall
  // back to HTML — an asset request must never receive index.html.
  if (req.mode === 'navigate') {
    e.respondWith(
      fetch(req)
        .then((r) => {
          if (r.ok) {
            const copy = r.clone();
            caches.open(CACHE).then((c) => c.put('./index.html', copy));
          }
          return r;
        })
        .catch(() => caches.match('./index.html'))
    );
    return;
  }

  // Static assets (JS, GLB, audio, images): stale-while-revalidate.
  // Serve the cache instantly, refresh it in the background, and prune
  // so the cache cannot grow without bound. Offline with no cache is a
  // plain 504 — never an HTML fallback for a non-HTML request.
  e.respondWith(
    caches.match(req).then((cached) => {
      const network = fetch(req)
        .then((r) => {
          if (r.ok && r.type === 'basic') {
            const copy = r.clone();
            caches.open(CACHE)
              .then((c) => c.put(req, copy))
              .then(() => pruneCache())
              .catch(() => {});
          }
          return r;
        })
        .catch(() => cached || new Response('', { status: 504, statusText: 'Offline' }));
      return cached || network;
    })
  );
});
