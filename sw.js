// Bunnys service worker — v26 (CACHE_VERSION v5).
// v2 pruned oldest-first across the WHOLE cache, so runtime audio/SFX
// could evict the precached shell, three.min.js and bunny.glb and
// offline reload broke. v3: precache entries are protected and never
// pruned; only runtime entries count toward the cap. JS/GLB/MP3 are
// network-first (versioned ?v=26 URLs in index.html, SFX included) so BGM/three/GLB/SFX
// can never go stale behind SWR; images stay stale-while-revalidate.
const CACHE_VERSION = 'v5'; // v26: SFX precached below; drop v4 so the old shell cannot linger
const CACHE = 'bunnys-' + CACHE_VERSION;
const MAX_RUNTIME = 64;
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.webp',
  './assets/three.min.js?v=26',
  './assets/models/bunny.glb?v=26',
  './assets/audio/bgm-grasslands.mp3?v=26',
  // v26: every SFX precached too — offline first-play used to be silent
  // until each sound had been fetched once online.
  './assets/audio/eat-sip.mp3?v=26',
  './assets/audio/eat-drink.mp3?v=26',
  './assets/audio/coin.mp3?v=26',
  './assets/audio/buy.mp3?v=26',
  './assets/audio/pop.mp3?v=26',
  './assets/audio/squeak.mp3?v=26',
  './assets/audio/spell.mp3?v=26',
  './assets/audio/spell-fire.mp3?v=26',
  './assets/audio/spell-ice.mp3?v=26',
  './assets/audio/spell-bolt.mp3?v=26',
  './assets/audio/start-chime.mp3?v=26',
  './assets/audio/defeat.mp3?v=26'
];
const PRECACHE_URLS = new Set(PRECACHE.map(p => new URL(p, self.location.href).href));
const NETWORK_FIRST = /\.(?:js|glb|mp3|webmanifest)$/i;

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

// Bounded runtime cache: precache is protected, oldest runtime first.
async function pruneCache() {
  const cache = await caches.open(CACHE);
  const keys = await cache.keys();
  const runtime = keys.filter((req) => !PRECACHE_URLS.has(req.url));
  const excess = runtime.length - MAX_RUNTIME;
  for (let i = 0; i < excess; i++) await cache.delete(runtime[i]);
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.headers.has('range')) return; // audio seeking: network partials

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
        .catch(async () =>
          (await caches.match('./index.html')) ||
          new Response('<!doctype html><title>Bunnys</title><p>Offline — reconnect once to finish installing Bunnys.</p>',
            { headers: { 'Content-Type': 'text/html; charset=utf-8' } }))
    );
    return;
  }

  // JS/GLB/audio: network-first so a new build's three/GLB/BGM is
  // never served stale; cache is the offline fallback only.
  if (NETWORK_FIRST.test(url.pathname)) {
    e.respondWith(
      fetch(req)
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
        .catch(async () =>
          (await caches.match(req)) ||
          new Response('', { status: 504, statusText: 'Offline' }))
    );
    return;
  }

  // Images etc: stale-while-revalidate, runtime-capped. Offline with
  // no cache is a plain 504 — never HTML for a non-HTML request.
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
