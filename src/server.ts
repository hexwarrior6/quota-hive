// T3 hub 协议层（docs/PLAN.md §2.4 精确契约）。
//   GET  /v0/management/auth-files   → { files: AuthFile[] } 列账号
//   POST /v0/management/api-call     → { status_code, body } 读额度（url 只判形状，一次对外请求都不发）
//   POST /v0/management/reset-quota  → 空兜底（我们不伪装成 codex，T3 不会调它）
// 路由挂在根路径：T3 会把 base 规范化后拼 v0/management/<path>（PLAN §2.3）。
import { createHash, timingSafeEqual } from 'node:crypto'
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseEnv } from 'node:util'
import { Hono } from 'hono'
import { serve } from '@hono/node-server'
import { createQuotaCache } from './cache.js'
import { loadAccounts, loadManagementKey } from './config.js'
import { collect } from './collectors/index.js'
import { detectShape, encodeClaude, encodeXai } from './hub/encode.js'
import type { AccountConfig, QuotaSnapshot } from './types.js'

export type AppDeps = {
  managementKey: string
  accounts: AccountConfig[]
  /** auth_index → 上游快照。阶段 3 在这层外包 5 分钟 TTL 缓存 + single-flight（src/cache.ts）。 */
  resolveSnapshot: (account: AccountConfig) => Promise<QuotaSnapshot>
  /** 一行/请求的调试日志；dev 起服务时开，测试时关。 */
  logRequests?: boolean
}

/** T3 发来的 api-call 请求体。header 里的 $TOKEN$ 占位符忽略：凭据用我们自己的环境变量。 */
type ApiCallRequest = {
  auth_index: string
  method?: string
  url: string
  header?: Record<string, string>
  data?: string
}

/** 非 2xx 降级（PLAN §2.4）：T3 只把该账号标 unavailable，其余账号照常。
 *  HTTP 层始终 200，业务状态放在响应体的 status_code 里（T3 读的是 ApiResponse.status_code）。
 *  注意：message 会透传展示，collector 实现时不要把凭据放进错误信息。 */
function unavailable(message: string) {
  return { status_code: 502, body: JSON.stringify({ error: message }) }
}

function bearerToken(headerValue: string | undefined): string | null {
  if (!headerValue?.startsWith('Bearer ')) return null
  return headerValue.slice('Bearer '.length)
}

/** 常量时间比较（先哈希对齐长度），避免 management key 的长度侧信道。 */
function keyMatches(candidate: string, expected: string): boolean {
  const a = createHash('sha256').update(candidate).digest()
  const b = createHash('sha256').update(expected).digest()
  return timingSafeEqual(a, b)
}

export function createApp(deps: AppDeps) {
  if (!deps.managementKey) {
    throw new Error('managementKey 不能为空（fail closed）')
  }
  const app = new Hono()

  if (deps.logRequests) {
    app.use('/v0/management/*', async (c, next) => {
      const start = Date.now()
      await next()
      console.log(`${c.req.method} ${c.req.path} → HTTP ${c.res.status} (${Date.now() - start}ms)`)
    })
  }

  // 每请求 Bearer 校验（PLAN §2.3 鉴权）
  app.use('/v0/management/*', async (c, next) => {
    const token = bearerToken(c.req.header('Authorization'))
    if (!token || !keyMatches(token, deps.managementKey)) {
      return c.json({ error: 'unauthorized' }, 401)
    }
    await next()
  })

  // ① 列账号：provider 只能是 codex/claude/xai/antigravity（config 校验已限制为前三种）；
  //    email 是唯一能塞显示名的字段；disabled 账号不下发。
  app.get('/v0/management/auth-files', (c) => {
    const files = deps.accounts
      .filter((a) => !a.disabled)
      .map((a) => ({ id: a.id, auth_index: a.id, provider: a.provider, email: a.label }))
    return c.json({ files })
  })

  // ② 读额度：auth_index → 账号 → 上游快照 → 按 url 形状编码（PLAN §4.2）
  app.post('/v0/management/api-call', async (c) => {
    const req = await c.req.json<ApiCallRequest>().catch(() => null)
    // HTTP 层恒 200，探测成败只在 envelope 的 status_code 里 —— dev 日志把它打出来
    const respond = (payload: { status_code: number; body: string }) => {
      if (deps.logRequests) {
        console.log(`  ↳ api-call ${req?.auth_index ?? '?'} → status_code ${payload.status_code}`)
      }
      return c.json(payload)
    }
    if (!req || typeof req.auth_index !== 'string' || typeof req.url !== 'string') {
      return respond(unavailable('bad request: auth_index / url 必填'))
    }
    const account = deps.accounts.find((a) => a.id === req.auth_index)
    if (!account || account.disabled) {
      return respond(unavailable(`unknown or disabled auth_index: ${req.auth_index}`))
    }

    // T3 传来的 url 只用于判定要哪种官方形状；不做任何转发
    const shape = detectShape(req.url)
    if (!shape) {
      return respond(unavailable(`无法从 url 识别形状: ${req.url}`))
    }
    if (shape === 'codex') {
      return respond(unavailable('形状 codex 后续阶段实现（当前支持 xai / claude）'))
    }

    let snapshot: QuotaSnapshot
    try {
      snapshot = await deps.resolveSnapshot(account)
    } catch (err) {
      return respond(unavailable(err instanceof Error ? err.message : String(err)))
    }
    if (snapshot.status === 'error') {
      return respond(unavailable(snapshot.message ?? '上游额度查询失败'))
    }

    const encoded = shape === 'xai' ? encodeXai(snapshot) : encodeClaude(snapshot)
    if (!encoded) {
      return respond(unavailable(`快照里没有可编码成 ${shape} 形状的窗口`))
    }
    // 最关键的坑（PLAN §2.4）：body 必须是 JSON 字符串（T3 用 fromJsonString 解），不是对象
    return respond({ status_code: 200, body: JSON.stringify(encoded) })
  })

  // ③ 空兜底：仅 codex 账号的 "Use reset" 会调它，我们永远不伪装成 codex
  app.post('/v0/management/reset-quota', (c) => c.json({}))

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
  const managementKey = loadManagementKey()
  const accounts = loadAccounts()

  // 调试开关：FIXTURE_SNAPSHOT 指向一个 QuotaSnapshot JSON 文件时，所有账号直接返回这份快照
  // （优先级最高，绕过 collector 与缓存）；正常路径：collector 外包 TTL 缓存 + single-flight
  // （PLAN §4.4）。成功与失败快照都负缓存 —— TTL 内不重试上游（401/403 不会自动重试）。
  const fixturePath = process.env.FIXTURE_SNAPSHOT
  const quotaCache = createQuotaCache((account) => collect(account), {
    onHit: (key, ageMs) => console.log(`  ↳ cache hit ${key}（${Math.round(ageMs / 1000)}s 前采集）`),
  })
  const resolveSnapshot: AppDeps['resolveSnapshot'] = fixturePath
    ? async () => JSON.parse(readFileSync(fixturePath, 'utf8')) as QuotaSnapshot
    : (account) => quotaCache.get(account)

  const port = Number(process.env.PORT) || 7860
  const host = process.env.HOST || '0.0.0.0'
  const app = createApp({ managementKey, accounts, resolveSnapshot, logRequests: true })

  const server = serve({ fetch: app.fetch, port, hostname: host }, (info) => {
    console.log(
      `t3-quota-bridge 已启动 http://127.0.0.1:${info.port}（bind ${host}），账号 ${accounts.length} 个`,
    )
    console.log(
      `T3 → Settings → Providers → Usage providers → Add hub：URL=http://127.0.0.1:${info.port}，managementKey=MANAGEMENT_KEY 的值`,
    )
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
