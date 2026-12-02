// Service worker: caches the app shell so it opens offline. Network-first so new versions show up
// right away. Never touches cross-origin requests (the live data comes from the gist and is never cached).
const CACHE = "desk-shell-v10";
const SHELL = ["./", "index.html", "app.css?v=10", "app.js?v=10", "chart.js?v=10", "manifest.json", "icons/apple-touch-icon.png"];
self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((ks) => Promise.all(ks.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const r = e.request;
  if (r.method !== "GET" || new URL(r.url).origin !== self.location.origin) return;
  e.respondWith(
    fetch(r).then((res) => { const copy = res.clone(); caches.open(CACHE).then((c) => c.put(r, copy)); return res; })
      .catch(() => caches.match(r, { ignoreSearch: false }).then((m) => m || caches.match("index.html")))
  );
});
