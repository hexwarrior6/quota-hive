// QuotaHive HTTP 层：只暴露中立的额度快照，不绑定任何客户端形状。
//   GET /api/quotas            → { quotas: QuotaSnapshot[], generatedAt: string }
//   GET /api/quotas?refresh=1  → 跳过 TTL 缓存重新采集
//   GET /health                → { ok: true }
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createQuotaCache } from './cache.js'
import { loadAccounts } from './config.js'
import { collect } from './collectors/index.js'
import { errorSnapshot } from './snapshot.js'
import type { AccountConfig, QuotaSnapshot } from './types.js'

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public')

export type AppDeps = {
  accounts: AccountConfig[]
  /** account → 上游快照。生产环境在这层外包 5 分钟 TTL 缓存 + single-flight。 */
  resolveSnapshot: (
    account: AccountConfig,
    options?: { refresh?: boolean },
  ) => Promise<QuotaSnapshot>
  /** 设置后 /api/* 需要 Authorization: Bearer <token>。 */
  apiToken?: string | null
  /** 一行/请求的调试日志；dev 起服务时开，测试时关。 */
  logRequests?: boolean
}

/** 常量时间比较（先哈希对齐长度），避免 token 长度侧信道。 */
function tokenMatches(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

function isLoopbackHost(host: string): boolean {
  return host === '127.0.0.1' || host === 'localhost' || host === '::1'
}

export function createApp(deps: AppDeps) {
  const app = new Hono()

  // PWA 与 API 同源时无影响；分开托管时靠 CORS + token。
  app.use('/api/*', cors({ origin: '*', allowHeaders: ['Authorization'], maxAge: 86400 }))

  if (deps.apiToken) {
    app.use('/api/*', async (c, next) => {
      const auth = c.req.header('authorization')
      if (!auth || !tokenMatches(auth, `Bearer ${deps.apiToken}`)) {
        return c.json({ error: 'unauthorized' }, 401)
      }
      await next()
    })
  }

  if (deps.logRequests) {
    app.use('/api/*', async (c, next) => {
      const start = Date.now()
      await next()
      console.log(`${c.req.method} ${c.req.path} → HTTP ${c.res.status} (${Date.now() - start}ms)`)
    })
  }

  app.get('/health', (c) => c.json({ ok: true }))

  app.get('/api/quotas', async (c) => {
    const refresh = c.req.query('refresh') === '1'
    const generatedAt = new Date().toISOString()
    const accounts = deps.accounts.filter((a) => !a.disabled)

    const quotas = await Promise.all(
      accounts.map(async (account) => {
        try {
          return await deps.resolveSnapshot(account, { refresh })
        } catch (err) {
          return errorSnapshot(account, err, generatedAt)
        }
      }),
    )

    return c.json({ quotas, generatedAt })
  })

  // PWA 静态资源（public/）：命中文件就返回，未命中继续走后续路由。
  app.use('/*', serveStatic({ root: PUBLIC_DIR }))

  return app
}

function isMainModule(): boolean {
  const entry = process.argv[1]
  if (!entry) return false
  return import.meta.url === pathToFileURL(entry).href
}

async function main(): Promise<void> {
  // .env 注入，dotenv 语义：真实环境变量优先，.env 只补缺
  // （Node 内置 loadEnvFile 是 .env 覆盖一切，会顶掉 shell / 部署平台注入的值，不用它）
  try {
    const parsed = parseEnv(readFileSync(path.resolve(process.cwd(), '.env'), 'utf8'))
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key] === undefined) process.env[key] = value
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }

  const accounts = loadAccounts()

  // 调试开关：FIXTURE_SNAPSHOT 指向一个 QuotaSnapshot JSON 文件时，所有账号直接返回这份快照
  // （优先级最高，绕过 collector 与缓存）；正常路径：collector 外包 TTL 缓存 + single-flight。
  const fixturePath = process.env.FIXTURE_SNAPSHOT
  const fixture = fixturePath
    ? (JSON.parse(readFileSync(fixturePath, 'utf8')) as QuotaSnapshot)
    : null

  const quotaCache = createQuotaCache((account) => collect(account), {
    onHit: (key, ageMs) => console.log(`  ↳ cache hit ${key}（${Math.round(ageMs / 1000)}s 前采集）`),
  })
  const resolveSnapshot: AppDeps['resolveSnapshot'] = fixture
    ? async (account) => ({ ...fixture, id: account.id, label: account.label })
    : (account, options) => quotaCache.get(account, options)

  const port = Number(process.env.PORT) || 7860
  const host = process.env.HOST || '127.0.0.1'
  const apiToken = process.env.API_TOKEN?.trim() || null

  if (!isLoopbackHost(host) && !apiToken) {
    console.warn('⚠️  HOST 绑定到非回环地址但未设置 API_TOKEN，局域网内任何人都能读取额度。')
  }

  const app = createApp({ accounts, resolveSnapshot, apiToken, logRequests: true })

  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    const shown = isLoopbackHost(host) ? '127.0.0.1' : host
    console.log(`QuotaHive 已启动 http://${shown}:${info.port}（bind ${host}），账号 ${accounts.length} 个`)
    console.log(`GET http://${shown}:${info.port}/api/quotas`)
    console.log(`PWA http://${shown}:${info.port}/`)
    if (apiToken) console.log('API_TOKEN 已启用：/api/* 需要 Bearer token')
  })

  const shutdown = (): void => {
    server.close()
    process.exit(0)
  }
  process.on('SIGINT', shutdown)
  process.on('SIGTERM', shutdown)
}

if (isMainModule()) {
  main().catch((err: unknown) => {
    console.error(`启动失败: ${err instanceof Error ? err.message : err}`)
    process.exit(1)
  })
}
