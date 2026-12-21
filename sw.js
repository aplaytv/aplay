/* A Play service worker: caches the app shell only, never video streams.
   Shell files are network-first so a new version reaches visitors on the
   next load instead of being trapped behind the old cache; the cache is
   only an offline fallback. */
const CACHE = "aplay-shell-v8";
const SHELL = ["./", "index.html", "style.css", "app.js", "manifest.json",
  "icons/icon-192.png", "icons/icon-512.png"];

self.addEventListener("install", ev => {
  ev.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", ev => {
  ev.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener("fetch", ev => {
  const url = new URL(ev.request.url);
  /* streams, playlists and the channel list always come from the network */
  if (ev.request.method !== "GET" ||
      url.pathname.endsWith(".m3u8") || url.pathname.endsWith(".ts") ||
      url.pathname.endsWith("channels.dat") || url.origin !== self.location.origin) {
    return;
  }
  ev.respondWith(
    fetch(ev.request).then(res => {
      if (res && res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then(c => c.put(ev.request, copy)).catch(() => {});
      }
      return res;
    }).catch(() => caches.match(ev.request))
  );
});
