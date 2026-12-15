// QuotaHive HTTP 层：只暴露中立的额度快照与插件元数据，不绑定任何客户端或固定提供商。
//   GET  /api/quotas            → { quotas: QuotaSnapshot[], generatedAt: string }
//   GET  /api/quotas?refresh=1  → 跳过 TTL 缓存重新采集
//   GET  /api/providers         → { providers: ProviderMeta[] }
//   POST /api/reload            → 重新扫描 plugins/ 与 config.yaml 并清缓存
//   GET  /health                → { ok: true }
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync, statSync } from 'node:fs'
import { networkInterfaces } from 'node:os'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { Hono } from 'hono'
import { cors } from 'hono/cors'
import { serve } from '@hono/node-server'
import { serveStatic } from '@hono/node-server/serve-static'
import { createQuotaCache } from './cache.js'
import { loadAccounts, resolveConfigPath } from './config.js'
import type { ProviderMeta } from './kit.js'
import { createPluginRegistry } from './plugins.js'
import { errorSnapshot } from './snapshot.js'
import type { AccountConfig, QuotaSnapshot } from './types.js'

const PUBLIC_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../public')

export type AppDeps = {
  accounts: AccountConfig[] | (() => AccountConfig[])
  /** account → 上游快照。生产环境在这层外包 5 分钟 TTL 缓存 + single-flight。 */
  resolveSnapshot: (
    account: AccountConfig,
    options?: { refresh?: boolean },
  ) => Promise<QuotaSnapshot>
  /** 已注册提供商元数据（供 /api/providers 与动态前端展示使用）。 */
  providers?: ProviderMeta[] | (() => ProviderMeta[])
  /** 请求前检查（可用于热感知 config.yaml / plugins/ 变更）。 */
  beforeApiRequest?: () => Promise<void> | void
  /** 显式触发重载回调（POST /api/reload）。 */
  onReload?: () => Promise<{ accounts: number; providers: number }>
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

function listLanIpv4(): string[] {
  const result: string[] = []
  for (const addrs of Object.values(networkInterfaces())) {
    for (const addr of addrs ?? []) {
      if (addr.family === 'IPv4' && !addr.internal) result.push(addr.address)
    }
  }
  return result
}

export function createApp(deps: AppDeps) {
  const app = new Hono()

  const readAccounts = () => (typeof deps.accounts === 'function' ? deps.accounts() : deps.accounts)
  const readProviders = () =>
    typeof deps.providers === 'function' ? deps.providers() : (deps.providers ?? [])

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

  app.get('/api/providers', async (c) => {
    await deps.beforeApiRequest?.()
    return c.json({ providers: readProviders() })
  })

  app.post('/api/reload', async (c) => {
    if (deps.onReload) {
      try {
        const summary = await deps.onReload()
        return c.json({ ok: true, ...summary })
      } catch {
        return c.json({ ok: false, error: '配置或插件重载失败，继续使用上一版配置' }, 503)
      }
    }
    return c.json({ ok: true, accounts: readAccounts().length, providers: readProviders().length })
  })

  app.get('/api/quotas', async (c) => {
    await deps.beforeApiRequest?.()
    const refresh = c.req.query('refresh') === '1'
    const generatedAt = new Date().toISOString()
    const accounts = readAccounts().filter((a) => !a.disabled)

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

function configMtime(configPath: string): number {
  try {
    return statSync(configPath).mtimeMs
  } catch {
    return 0
  }
}

async function main(): Promise<void> {
  // .env 注入，dotenv 语义：真实环境变量优先，.env 只补缺
  try {
    const parsed = parseEnv(readFileSync(path.resolve(process.cwd(), '.env'), 'utf8'))
    for (const [key, value] of Object.entries(parsed)) {
      if (process.env[key] === undefined) process.env[key] = value
    }
  } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code !== 'ENOENT') throw err
  }

  const configPath = resolveConfigPath(process.env['CONFIG_PATH'])
  let registry = await createPluginRegistry()
  let accounts = loadAccounts(configPath, { registry })
  const readInputs = () => JSON.stringify([configMtime(configPath), registry.dirsSignature()])
  let appliedInputs = readInputs()
  let failedInputs: string | undefined

  const fixturePath = process.env.FIXTURE_SNAPSHOT
  const fixture = fixturePath
    ? (JSON.parse(readFileSync(fixturePath, 'utf8')) as QuotaSnapshot)
    : null

  const quotaCache = createQuotaCache((account, signal) => registry.collect(
    account,
    (input, init) => {
      const callerSignal = init?.signal ?? (input instanceof Request ? input.signal : undefined)
      return fetch(input, { ...init, signal: callerSignal ? AbortSignal.any([signal, callerSignal]) : signal })
    },
    fetch,
  ), {
    onHit: (key, ageMs) => console.log(`  ↳ cache hit ${key}（${Math.round(ageMs / 1000)}s 前采集）`),
  })

  let reloadInflight: Promise<{ accounts: number; providers: number }> | null = null
  const reloadAll = async (): Promise<{ accounts: number; providers: number }> => {
    if (reloadInflight) return reloadInflight
    reloadInflight = (async () => {
      const inputs = readInputs()
      try {
        const nextRegistry = await createPluginRegistry()
        const nextAccounts = loadAccounts(configPath, { registry: nextRegistry })
        if (inputs !== readInputs()) throw new Error('重载期间配置或插件发生变化')
        registry = nextRegistry
        accounts = nextAccounts
      } catch (err) {
        failedInputs = inputs
        throw err
      }
      appliedInputs = inputs
      failedInputs = undefined
      quotaCache.clear()
      console.log(`↻ 热重载完成：插件 ${registry.list().length} 个，账号 ${accounts.length} 个`)
      return { accounts: accounts.length, providers: registry.list().length }
    })().finally(() => {
      reloadInflight = null
    })
    return reloadInflight
  }

  const syncIfChanged = async (): Promise<void> => {
    try {
      const inputs = readInputs()
      if (inputs !== appliedInputs && inputs !== failedInputs) {
        await reloadAll()
      }
    } catch (err) {
      console.warn('QuotaHive 热重载失败，继续使用上一版配置', err)
    }
  }

  const resolveSnapshot: AppDeps['resolveSnapshot'] = fixture
    ? async (account) => ({ ...fixture, id: account.id, label: account.label })
    : (account, options) => quotaCache.get(account, options)

  const port = Number(process.env.PORT) || 7860
  const host = process.env.HOST || '127.0.0.1'
  const apiToken = process.env.API_TOKEN?.trim() || null

  if (!isLoopbackHost(host) && !apiToken) {
    console.warn('⚠️  HOST 绑定到非回环地址但未设置 API_TOKEN，局域网内任何人都能读取额度。')
  }

  const app = createApp({
    accounts: () => accounts,
    providers: () => registry.list(),
    resolveSnapshot,
    beforeApiRequest: syncIfChanged,
    onReload: async () => {
      try {
        return await reloadAll()
      } catch (err) {
        console.warn('QuotaHive 手动重载失败，继续使用上一版配置', err)
        throw err
      }
    },
    apiToken,
    logRequests: true,
  })

  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    const isWildcard = host === '0.0.0.0' || host === '::'
    const shown = isLoopbackHost(host) || isWildcard ? '127.0.0.1' : host
    console.log(
      `QuotaHive 已启动 http://${shown}:${info.port}（bind ${host}），插件 ${registry.list().length} 个，账号 ${accounts.length} 个`,
    )
    if (isWildcard) {
      for (const ip of listLanIpv4()) {
        console.log(`LAN  http://${ip}:${info.port}/`)
      }
    }
    console.log(`GET  http://${shown}:${info.port}/api/quotas`)
    console.log(`GET  http://${shown}:${info.port}/api/providers`)
    console.log(`POST http://${shown}:${info.port}/api/reload`)
    console.log(`PWA  http://${shown}:${info.port}/`)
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
