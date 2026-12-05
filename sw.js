// Keeps the app working offline-ish and reuses past model runs (they never change once published).
const SHELL = "sd-shell-v9";
const RUNS = "sd-runs";
const FILES = ["./", "index.html", "app.js", "regions.js", "manifest.webmanifest", "icon-180.png", "icon-512.png",
  "vendor/d3-array.min.js", "vendor/d3-geo.min.js", "vendor/topojson-client.min.js", "data/countries-50m.json", "data/states-10m.json"];

self.addEventListener("install", (e) => { e.waitUntil(caches.open(SHELL).then((c) => c.addAll(FILES)).then(() => self.skipWaiting())); });
self.addEventListener("activate", (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k.startsWith("sd-shell-") && k !== SHELL).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET") return;
  // Model data for a fixed run (past runs, and the latest run's map requests, which name the run's
  // start and end hour) never changes, so answer from the phone when we can and mark it as free.
  const isRun = (url.hostname === "raw.githubusercontent.com" && url.pathname.includes("/data/runs/")) ||
    url.hostname === "single-runs-api.open-meteo.com" ||
    (url.hostname === "api.open-meteo.com" && url.pathname === "/v1/forecast" && url.searchParams.has("start_hour"));
  if (isRun) {
    e.respondWith(caches.open(RUNS).then(async (c) => {
      const hit = await c.match(e.request);
      if (hit) {
        const h = new Headers(hit.headers); h.set("x-sd-cache", "hit");
        return new Response(await hit.blob(), { status: hit.status, headers: h });
      }
      const res = await fetch(e.request);
      if (res.ok) {
        await c.put(e.request, res.clone());
        const keys = await c.keys();
        for (let i = 0; i < keys.length - 150; i++) await c.delete(keys[i]);
      }
      return res;
    }));
    return;
  }
  // The app's own files: network first so updates arrive, cache when offline.
  if (url.origin === self.location.origin) {
    e.respondWith(fetch(e.request).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(SHELL).then((c) => c.put(e.request, copy)); }
      return res;
    }).catch(() => caches.match(e.request)));
  }
});
