// Bunnys service worker — v42 (CACHE_VERSION v21).
// v2 pruned oldest-first across the WHOLE cache, so runtime audio/SFX
// could evict the precached shell, three.min.js and bunny.glb and
// offline reload broke. v3: precache entries are protected and never
// pruned; only runtime entries count toward the cap. JS/GLB/MP3 are
// network-first (versioned ?v=42 URLs in index.html, SFX included) so BGM/three/GLB/SFX
// can never go stale behind SWR; images stay stale-while-revalidate.
const CACHE_VERSION = 'v21'; // v42: drop v20 so the v41 shell cannot linger
const CACHE = 'bunnys-' + CACHE_VERSION;
const MAX_RUNTIME = 64;
const PRECACHE = [
  './',
  './index.html',
  './manifest.webmanifest',
  './icon.webp',
  './assets/three.min.js?v=42',
  './assets/models/bunny.glb?v=42',
  './assets/audio/bgm-grasslands.mp3?v=42',
  // every SFX precached too — offline first-play used to be silent
  // until each sound had been fetched once online.
  './assets/audio/eat-sip.mp3?v=42',
  './assets/audio/eat-drink.mp3?v=42',
  './assets/audio/coin.mp3?v=42',
  './assets/audio/buy.mp3?v=42',
  './assets/audio/pop.mp3?v=42',
  './assets/audio/squeak.mp3?v=42',
  './assets/audio/spell.mp3?v=42',
  './assets/audio/spell-fire.mp3?v=42',
  './assets/audio/spell-ice.mp3?v=42',
  './assets/audio/spell-bolt.mp3?v=42',
  './assets/audio/start-chime.mp3?v=42',
  './assets/audio/defeat.mp3?v=42'
];
const PRECACHE_URLS = new Set(PRECACHE.map(p => new URL(p, self.location.href).href));
const NETWORK_FIRST = /\.(?:js|glb|mp3|webmanifest)$/i;

self.addEventListener('install', (e) => {
  // v40: addAll is atomic — one missing SFX file killed the whole
  // SW install and the old shell stayed forever. Shell/three/GLB
  // are critical (addAll); audio is best-effort per file.
  // v41: critical is only the page + three.js. A missing GLB (the
  // game falls back to procedural bunnys), icon or manifest used
  // to kill the whole install via atomic addAll, same as audio.
  const critical = PRECACHE.filter((u) => u === './' || u === './index.html' || /three\.min\.js/.test(u));
  const rest = PRECACHE.filter((u) => critical.indexOf(u) === -1);
  e.waitUntil(
    caches.open(CACHE)
      .then(async (c) => {
        await c.addAll(critical);
        await Promise.allSettled(rest.map((u) => c.add(u)));
      })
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

async function rangeFromCache(req, e) {
  const cache = await caches.open(CACHE);
  let full = await cache.match(req.url);
  // v42: a stored 206 partial/error sliced as the full file corrupts
  // every later range — only a real 200 is the full copy.
  if (full && full.status !== 200) {
    await cache.delete(req.url).catch(() => {});
    full = null;
  }
  if (!full) {
    // v41: ignoreSearch used to serve the OLD ?v= BGM forever after
    // a version bump inside the same SW cache (range requests never
    // revalidated). Exact miss goes to network first; the skewed
    // copy is only the offline fallback. The put is waitUntil'd +
    // pruned (a floating put could be killed mid-write and range
    // entries bypassed the runtime cap), and only a real 200 is
    // stored as the "full" file (a 206 partial sliced as full
    // corrupts every later range).
    try {
      const res = await fetch(req.url);
      // v42: a 206 partial (server ranged despite no Range header we
      // sent) must be returned as-is, never sliced again as full.
      if (res.status !== 200) return res;
      if (res.status === 200 && !res.redirected) {
        const copy = res.clone();
        const put = caches.open(CACHE)
          .then((c) => c.put(req.url, copy)).then(() => pruneCache()).catch(() => {});
        if (e) e.waitUntil(put);
      }
      full = res;
    } catch {
      full = await cache.match(req.url, { ignoreSearch: true });
      if (!full) return new Response('', { status: 504, statusText: 'Offline' });
    }
  }
  const buf = await full.clone().arrayBuffer();
  const m = /^bytes=(\d*)-(\d*)$/.exec(req.headers.get('range') || '');
  const type = full.headers.get('Content-Type') || 'audio/mpeg';
  if (!m) {
    return new Response(buf, { status: 200, headers: {
      'Content-Type': type, 'Accept-Ranges': 'bytes',
      'Content-Length': String(buf.byteLength) } });
  }
  const start = m[1] === '' ? Math.max(0, buf.byteLength - Number(m[2] || 0)) : Number(m[1]);
  const end = m[1] === '' || m[2] === '' ? buf.byteLength - 1 : Math.min(Number(m[2]), buf.byteLength - 1);
  if (start > end || start >= buf.byteLength) {
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + buf.byteLength } });
  }
  const slice = buf.slice(start, end + 1);
  return new Response(slice, { status: 206, headers: {
    'Content-Type': type, 'Accept-Ranges': 'bytes',
    'Content-Range': 'bytes ' + start + '-' + end + '/' + buf.byteLength,
    'Content-Length': String(slice.byteLength) } });
}

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.headers.has('range')) {
    // v28 offline BGM: media elements ask for byte ranges, and the old
    // bypass sent those straight to the network — offline, the precached
    // BGM never played. Answer ranges from the full cached copy
    // (fetching + caching the whole file first when online).
    if (/\.mp3$/i.test(url.pathname)) e.respondWith(rangeFromCache(req, e));
    return;
  }

  if (req.mode === 'navigate') {
    // v40: network-first with no timeout stranded the player on a
    // blank page on a hanging connection, and a 404/500 deep link
    // was served as-is despite a cached shell. Race 3.5s, fall
    // back to the cached shell on timeout/non-ok, keep refreshing
    // the cache in the background (waitUntil, not a floating put
    // the SW could be killed before finishing).
    const network = fetch(req).then((r) => {
      // v41: never cache a redirected response for navigations —
      // serving it back to a navigate request errors in Chrome.
      if (r.ok && !r.redirected) {
        const copy = r.clone();
        e.waitUntil(caches.open(CACHE).then((c) => c.put('./index.html', copy)).catch(() => {}));
      }
      return r;
    });
    e.waitUntil(network.catch(() => {}));
    e.respondWith((async () => {
      const cached = (await caches.match('./index.html')) ||
        (await caches.match('./'));
      try {
        const r = await Promise.race([
          network,
          new Promise((res) => setTimeout(() => res(null), 3500))
        ]);
        if (r && (r.ok || !cached)) return r;
        if (cached) return cached;
        if (r) return r;
      } catch (err) { if (cached) return cached; }
      return new Response('<!doctype html><title>Bunnys</title><p>Offline — reconnect once to finish installing Bunnys.</p>',
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } });
    })());
    return;
  }

  // JS/GLB/audio: network-first so a new build's three/GLB/BGM is
  // never served stale; cache is the offline fallback only.
  if (NETWORK_FIRST.test(url.pathname)) {
    // v41: network-first with no timeout stranded boot/BGM on a
    // hanging connection despite a cached copy (nav had a race,
    // assets did not). Race 4s, fall back to cache (ignoreSearch
    // for ?v= skew), keep refreshing in the background.
    const network = fetch(req).then((r) => {
      // v42: only a real 200 is stored — cache.put of a 206 partial
      // throws in Chrome and a stored partial poisons range slices.
      if (r.status === 200 && !r.redirected && r.type === 'basic') {
        const copy = r.clone();
        e.waitUntil(caches.open(CACHE)
          .then((c) => c.put(req, copy))
          .then(() => pruneCache())
          .catch(() => {}));
      }
      return r;
    });
    e.waitUntil(network.catch(() => {}));
    e.respondWith((async () => {
      const cached = (await caches.match(req)) ||
        (await caches.match(req, { ignoreSearch: true }));
      try {
        const r = await Promise.race([
          network,
          new Promise((res) => setTimeout(() => res(null), 4000))
        ]);
        if (r && (r.ok || !cached)) return r;
        if (cached) return cached;
        if (r) return r;
      } catch (err) { if (cached) return cached; }
      return new Response('', { status: 504, statusText: 'Offline' });
    })());
    return;
  }

  // Images etc: stale-while-revalidate, runtime-capped. Offline with
  // no cache is a plain 504 — never HTML for a non-HTML request.
  e.respondWith(
    caches.match(req).then(async (cached) => {
      // v42: version-skewed copy (?v= bump) is the offline fallback,
      // same as network-first assets — exact-only match 504'd the icon.
      if (!cached) cached = await caches.match(req, { ignoreSearch: true });
      const network = fetch(req)
        .then((r) => {
          if (r.status === 200 && !r.redirected && r.type === 'basic') {
            const copy = r.clone();
            e.waitUntil(caches.open(CACHE)
              .then((c) => c.put(req, copy))
              .then(() => pruneCache())
              .catch(() => {}));
          }
          return r;
        })
        .catch(() => cached || new Response('', { status: 504, statusText: 'Offline' }));
      return cached || network;
    })
  );
});
