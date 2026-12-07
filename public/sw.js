// 只缓存应用外壳；/api/* 永远走网络，避免把额度数据缓存成过期值。
// 版本号与 index.html 的 ?v= 保持同步：版本号 = 新 URL，
// 新 cache 名让旧缓存整体失效，SHELL 预缓存带版本 URL 保证离线可用。
const V = '10'
const CACHE = `quota-hive-shell-v${V}`
const SHELL = [
  '/',
  '/index.html',
  `/tokens.css?v=${V}`,
  `/styles.css?v=${V}`,
  `/app.js?v=${V}`,
  '/pace.js',
  '/fonts/SmileySans-Oblique.woff2',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  '/icons/icon-192.png',
  '/icons/icon-512.png',
  '/icons/icon-maskable-512.png',
]

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE).then((cache) => cache.addAll(SHELL)).then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  )
})

self.addEventListener('fetch', (event) => {
  const { request } = event
  const url = new URL(request.url)

  if (request.method !== 'GET' || url.origin !== self.location.origin) return
  if (url.pathname.startsWith('/api/') || url.pathname === '/health') return

  // 导航请求：网络优先，离线回退到缓存的 index.html
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(() => caches.match('/index.html').then((r) => r || Response.error())),
    )
    return
  }

  // 静态资源：缓存优先，回退网络并写入缓存
  event.respondWith(
    caches.match(request).then(
      (cached) =>
        cached ||
        fetch(request).then((res) => {
          const copy = res.clone()
          caches.open(CACHE).then((cache) => cache.put(request, copy)).catch(() => {})
          return res
        }),
    ),
  )
})
