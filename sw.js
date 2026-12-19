/* A Play service worker: caches the app shell only, never video streams. */
const CACHE = "aplay-shell-v1";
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
  if (url.pathname.endsWith(".m3u8") || url.pathname.endsWith(".ts") ||
      url.pathname.endsWith("channels.dat") || url.origin !== self.location.origin) {
    return;
  }
  ev.respondWith(
    caches.match(ev.request).then(hit => hit || fetch(ev.request))
  );
});
