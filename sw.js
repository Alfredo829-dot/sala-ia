// Sala IA — Service Worker (PWA)
const CACHE_NAME = "sala-ia-v4.9.19";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/styles.css",
  "./js/ui.js",
  "./js/store.js",
  "./js/api.js",
  "./js/engine.js",
  "./js/templates.js",
  "./js/tools.js",
  "./js/evolution.js",
  "./js/extras.js",
  "./js/seeds.js",
  "./js/ensayo.js",
  "./js/camino.js",
  "./vendor/photoswipe.esm.min.js",
  "./vendor/photoswipe.css",
  "./vendor/idb-keyval.js",
  "./vendor/compressor.min.js",
  "./vendor/fuse.min.mjs",
  "./vendor/marked.esm.js",
  "./vendor/purify.es.mjs",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_NAME && k.startsWith("sala-ia-")).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return; // las llamadas POST a las APIs pasan directo a la red
  const url = new URL(req.url);

  // APIs externas: siempre red primero, nunca caché
  if (url.origin !== self.location.origin) {
    event.respondWith(fetch(req).catch(() => new Response("", { status: 504, statusText: "Sin conexión" })));
    return;
  }

  // Archivos de la app: red primero (las actualizaciones llegan al momento), caché solo si no hay internet
  event.respondWith(
    fetch(req)
      .then((res) => {
        if (res && res.status === 200) {
          const copy = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return res;
      })
      .catch(() => caches.match(req).then((cached) => cached || caches.match("./index.html")))
  );
});
