const CACHE_NAME = "ouch-v0.6";

// 只缓存静态资源（CSS/JS/图片/音频），不缓存 HTML 页面
const URLS_TO_CACHE = [
  "./style.css",
  "./script.js",
  "./manifest.json",
  "./assets/ouch2.mp3",
  "./assets/up.mp3",
  "./assets/down.mp3",
  "./assets/left.mp3",
  "./assets/right.mp3",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
];

// 所有需要实时走服务端逻辑的路径（不走缓存）
const NETWORK_ONLY = [
  "/login",
  "/login/github",
  "/oauth/callback",
  "/logout",
  "/me",
  "/",           // 主页面有登录门禁
  "/index.html", // 同上
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(URLS_TO_CACHE))
  );
  // 新 SW 立即接管，不等旧 SW 释放
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  // 清掉旧版本缓存
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // 登录相关路由和 HTML 页面 → 始终走网络
  if (NETWORK_ONLY.some((p) => url.pathname === p)) {
    return;
  }

  // 静态资源 → 缓存优先，网络兜底
  event.respondWith(
    caches.match(event.request).then((cached) => cached || fetch(event.request))
  );
});
