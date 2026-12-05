const CACHE_NAME = "vyapar-ai-erp-v1.0.1";
const PRECACHE_URLS = [
  "/",
  "/login/",
  "/onboarding/",
  "/dashboard/",
  "/billing/",
  "/invoices/",
  "/invoice/",
  "/inventory/",
  "/purchases/scan/",
  "/khata/",
  "/insights/",
  "/field/orders/",
  "/field/deliveries/",
  "/catalog/",
  "/reports/",
  "/sync-conflicts/",
  "/settings/",
  "/manifest.json",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE_URLS))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  // Strictly bypass Supabase Auth, REST, Edge Functions, and Storage
  if (
    url.hostname.endsWith("supabase.co") ||
    url.pathname.startsWith("/auth/") ||
    url.pathname.startsWith("/rest/") ||
    url.pathname.startsWith("/functions/") ||
    url.pathname.startsWith("/storage/")
  ) {
    return;
  }

  if (url.origin !== self.location.origin) return;

  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      if (cached) return cached;
      return fetch(request)
        .then((response) => {
          if (response.ok) {
            const clone = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          }
          return response;
        })
        .catch(() => {
          if (request.mode === "navigate") {
            return caches.match("/");
          }
          return new Response("Offline", { status: 503 });
        });
    })
  );
});
