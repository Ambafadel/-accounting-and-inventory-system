/* لؤلؤة المهرة — offline shell service worker (v2)
 * Strategy:
 *  - precache the app shell (index.html + manifest + icon); built assets are
 *    discovered and cached as they are requested (cache-first afterwards)
 *  - cache-first for same-origin static assets (hashed by Vite → safe forever)
 *  - network-first for navigations, falling back to the cached shell offline
 *  - never cache API calls (sync endpoint) or non-GET requests
 *  - updates: a new worker installs in the background; the page shows an
 *    «تحديث الآن» banner and only then posts SKIP_WAITING. Activating cleans
 *    stale caches. Bump CACHE_VERSION whenever the caching strategy changes.
 */
const CACHE_VERSION = "v3";
const CACHE = `lulua-shell-${CACHE_VERSION}`;
const SHELL = ["/", "/index.html", "/manifest.webmanifest", "/icon.svg", "/icon-192.png", "/icon-512.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL))
      .catch(() => { /* a missing shell entry must not block installation */ }),
  );
  // Deliberately no unconditional skipWaiting(): the page asks for it when the
  // user accepts the update, so we never swap assets under an open editor.
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
  } else if (data.type === "GET_VERSION") {
    try { event.source && event.source.postMessage({ type: "SW_VERSION", version: CACHE_VERSION }); } catch { /* ignore */ }
  }
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;

  // Navigations: network first so updates land, fall back to cached shell offline.
  if (req.mode === "navigate") {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put("/index.html", copy)).catch(() => {});
          return res;
        })
        .catch(() => caches.match("/index.html").then((r) => r || Response.error())),
    );
    return;
  }

  // Static assets: cache-first, populate on miss.
  event.respondWith(
    caches.match(req).then((hit) => {
      if (hit) return hit;
      return fetch(req).then((res) => {
        if (res && res.status === 200 && res.type === "basic") {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        }
        return res;
      }).catch(() => Response.error());
    }),
  );
});
