// 只缓存应用外壳；/api/* 永远走网络，避免把额度数据缓存成过期值。
// 版本号与 index.html 的 ?v= 保持同步：版本号 = 新 URL，
// 新 cache 名让旧缓存整体失效，SHELL 预缓存带版本 URL 保证离线可用。
const V = '14'
const CACHE_PREFIX = 'quota-hive-shell-v'
const CACHE = `${CACHE_PREFIX}${V}`
const SHELL = [
  '/',
  '/index.html',
  `/tokens.css?v=${V}`,
  `/styles.css?v=${V}`,
  // Both files are pinned to the same Hex6VI revision.
  '/vendor/hex6-ui/89c74e2/hex6-ui.css',
  '/vendor/hex6-ui/89c74e2/tokens.css',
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
    caches.open(CACHE)
      .then((cache) => cache.addAll(SHELL.map((url) => new Request(url, {
        cache: 'reload',
        redirect: 'error',
      }))))
      .then(() => self.skipWaiting()),
  )
})

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys
        .filter((key) => key.startsWith(CACHE_PREFIX) && key !== CACHE)
        .map((key) => caches.delete(key))))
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
      fetch(request).catch(async () => {
        const cache = await caches.open(CACHE)
        return (await cache.match('/index.html')) || Response.error()
      }),
    )
    return
  }

  // 只使用安装时验证成功的外壳。运行时失败的响应不会进入缓存。
  if (!SHELL.includes(url.pathname + url.search)) return
  event.respondWith((async () => {
    const cache = await caches.open(CACHE)
    return (await cache.match(request)) || fetch(request)
  })())
})
