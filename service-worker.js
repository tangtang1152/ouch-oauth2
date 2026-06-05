const CACHE_NAME = "ouch-v0.5";
const URLS_TO_CACHE = [
  "./",
  "./index.html",
  "./style.css",
  "./script.js",
  "./manifest.json",
  "./assets/ouch2.mp3",
  "./assets/up.mp3",
  "./assets/down.mp3",
  "./assets/left.mp3",
  "./assets/right.mp3",
  "./assets/icon-192.png",
  "./assets/icon-512.png"
];

// OAuth 路由不走缓存
const SKIP_CACHE_PREFIXES = [
  "/login/github",
  "/oauth/callback",
  "/logout",
  "/me"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(cache => cache.addAll(URLS_TO_CACHE))
  );
});

self.addEventListener("fetch", event => {
  const url = new URL(event.request.url);

  // 跳过 OAuth 路由，始终走网络
  if (SKIP_CACHE_PREFIXES.some(p => url.pathname.startsWith(p))) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then(response => response || fetch(event.request))
  );
});