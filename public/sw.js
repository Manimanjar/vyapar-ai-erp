// VyaparAI ERP service worker.
// Cache namespace is derived from the deployed version.json buildId so every
// git push produces a fresh shell; navigations, RSC payloads and JSON use
// network-first with offline fallback.

const FALLBACK_VERSION = "v1.1.1";
const PRECACHE_ROUTES = [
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

let cacheNamePromise = null;

function getCacheName() {
  if (!cacheNamePromise) {
    cacheNamePromise = fetch("/version.json", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((info) => {
        if (info && typeof info.version === "string" && typeof info.buildId === "string") {
          return `vyapar-ai-erp-${info.version}-${info.buildId}`;
        }
        return `vyapar-ai-erp-${FALLBACK_VERSION}`;
      })
      .catch(() => `vyapar-ai-erp-${FALLBACK_VERSION}`);
  }
  return cacheNamePromise;
}

async function precacheRoute(cache, route) {
  try {
    const response = await fetch(route, { cache: "reload" });
    if (!response.ok) return;
    const clone = response.clone();
    await cache.put(route, response);
    const contentType = response.headers.get("content-type") || "";
    if (contentType.includes("text/html")) {
      const html = await clone.text();
      const assetMatches = html.match(/(?:src|href)="(\/_next\/static\/[^"]+)"/g) || [];
      const assets = new Set();
      for (const match of assetMatches) {
        const url = match.replace(/^(?:src|href)="/, "").replace(/"$/, "");
        if (url) assets.add(url);
      }
      await Promise.all(
        Array.from(assets).map(async (asset) => {
          try {
            const existing = await cache.match(asset);
            if (existing) return;
            const assetRes = await fetch(asset);
            if (assetRes.ok) await cache.put(asset, assetRes);
          } catch {
            // Individual asset precache failures should not fail install.
          }
        })
      );
    }
  } catch {
    // Route missing or offline during install.
  }
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const cacheName = await getCacheName();
      const cache = await caches.open(cacheName);
      const urls = [];
      for (const route of PRECACHE_ROUTES) {
        urls.push(route);
        if (route !== "/" && route.endsWith("/")) {
          urls.push(`${route}index.txt`);
        } else if (route === "/") {
          urls.push("/index.txt");
        }
      }
      await Promise.all(urls.map((url) => precacheRoute(cache, url)));
    })()
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const activeCacheName = await getCacheName();
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith("vyapar-ai-erp-") && key !== activeCacheName)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

function isBypassed(url) {
  return (
    url.hostname.endsWith("supabase.co") ||
    url.pathname.startsWith("/auth/") ||
    url.pathname.startsWith("/rest/") ||
    url.pathname.startsWith("/functions/") ||
    url.pathname.startsWith("/storage/") ||
    url.pathname === "/version.json" ||
    url.pathname === "/sw.js"
  );
}

async function putInCache(request, response) {
  if (!response || !response.ok || response.type === "opaque") return;
  try {
    const cacheName = await getCacheName();
    const cache = await caches.open(cacheName);
    await cache.put(request, response.clone());
  } catch {
    // Best-effort cache write.
  }
}

async function networkFirst(request, fallbackToRoot) {
  try {
    const response = await fetch(request);
    if (response && response.ok) {
      await putInCache(request, response);
      return response;
    }
    throw new Error(`HTTP ${response.status}`);
  } catch {
    const cached = await caches.match(request, { ignoreSearch: true });
    if (cached) return cached;
    if (fallbackToRoot) {
      const root = await caches.match("/", { ignoreSearch: true });
      if (root) return root;
    }
    return new Response("Offline", { status: 503 });
  }
}

async function staleWhileRevalidate(request) {
  const cached = await caches.match(request, { ignoreSearch: true });
  const network = fetch(request)
    .then(async (response) => {
      if (response && response.ok) await putInCache(request, response);
      return response;
    })
    .catch(() => null);
  if (cached) return cached;
  const response = await network;
  return response || new Response("Offline", { status: 503 });
}

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (isBypassed(url)) return;
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request, true));
    return;
  }

  const isRsc =
    url.pathname.endsWith(".txt") ||
    request.headers.get("RSC") === "1" ||
    url.searchParams.has("_rsc");
  const isJson = url.pathname.endsWith(".json");

  if (isRsc || isJson) {
    event.respondWith(networkFirst(request, false));
    return;
  }

  if (url.pathname.startsWith("/_next/static/")) {
    event.respondWith(
      caches.match(request, { ignoreSearch: true }).then((cached) => {
        if (cached) return cached;
        return fetch(request).then(async (response) => {
          if (response && response.ok) await putInCache(request, response);
          return response;
        });
      })
    );
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});
