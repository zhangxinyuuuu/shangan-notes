// 上岸手记的离线外壳。只缓存同源静态资源；GitHub API（跨域）和本机 /api 请求永远走网络，不碰同步数据。

const CACHE_NAME = "shangan-shell-20261229-4";

const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./assets/app.js",
  "./assets/db.js",
  "./assets/editor.js",
  "./assets/export.js",
  "./assets/export-ui.js",
  "./assets/github-sync.js",
  "./assets/handwriting.js",
  "./assets/icons.js",
  "./assets/review.js",
  "./assets/sync-ui.js",
  "./assets/sync.js",
  "./assets/util.js",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_SHELL))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key.startsWith("shangan-shell-") && key !== CACHE_NAME)
            .map((key) => caches.delete(key))
        )
      )
      .then(() => self.clients.claim())
  );
});

async function putInCache(request, response) {
  if (!response || !response.ok) return;
  try {
    const cache = await caches.open(CACHE_NAME);
    await cache.put(request, response.clone());
  } catch (error) {
    /* 缓存失败不应该影响页面使用 */
  }
}

self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;
  if (url.pathname.startsWith("/api/")) return;
  if (url.pathname.endsWith("/sw.js")) return;

  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then(async (response) => {
          if (response && response.ok) {
            try {
              const cache = await caches.open(CACHE_NAME);
              await cache.put("./index.html", response.clone());
            } catch (error) {
              /* ignore */
            }
          }
          return response;
        })
        .catch(async () => {
          const cache = await caches.open(CACHE_NAME);
          return (
            (await cache.match("./index.html")) ||
            (await cache.match("./")) ||
            Response.error()
          );
        })
    );
    return;
  }

  event.respondWith(
    fetch(request)
      .then(async (response) => {
        await putInCache(request, response);
        return response;
      })
      .catch(async () => {
        const cached = await caches.match(request);
        return cached || Response.error();
      })
  );
});
