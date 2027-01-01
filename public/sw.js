/* v1.14.0: minimal PWA service worker.
   Installs the dashboard as a phone app (home screen icon, standalone window).
   Network-first: every request goes online, and only when the network fails
   (Render sleep / offline) do we fall back to the cached copy. Nothing is
   pre-cached, so BUSY/API data is never served stale. */
var CACHE = 'mmsk-pwa-v1';

self.addEventListener('install', function () {
  self.skipWaiting();
});

self.addEventListener('activate', function (event) {
  event.waitUntil((async function () {
    var names = await caches.keys();
    await Promise.all(names.filter(function (name) { return name !== CACHE; }).map(function (name) { return caches.delete(name); }));
    await self.clients.claim();
  })());
});

self.addEventListener('fetch', function (event) {
  if (event.request.method !== 'GET') return;
  event.respondWith((async function () {
    try {
      var fresh = await fetch(event.request);
      var cache = await caches.open(CACHE);
      cache.put(event.request, fresh.clone()).catch(function () {});
      return fresh;
    } catch (e) {
      var cached = await caches.match(event.request);
      if (cached) return cached;
      throw e;
    }
  })());
});
