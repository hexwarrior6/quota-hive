// 商汤日日新 Token Plan collector（docs/archive/PLAN-t3.md §3 商汤行 / §2.5 claude 形状）。
// 端点（控制台逆向，官方未文档化）：
//   GET https://platform.sensenova.cn/lite/console/v1/tokenplan/pool-usage
//   Authorization: Bearer <token>
// 响应：{ plan, pools: [{ id, name, pool_type: "default"|"dedicated", model_ids[],
//         window_5h: { limit, used, remaining, reset_at(Unix 秒字符串) },
//         window_7d: { ... }, ... }] } —— 数字都是字符串
// 窗口映射：window_5h → {kind:"session"}，window_7d → {kind:"weekly"}；
//   usedPercent = used/limit*100（用户 2026-11-15 控制台确认周窗口真实存在，官方 FAQ 漏写）。
// 凭据（credentialEnv 为基名，如 SENSENOVA；按序尝试，401/403 自动回退）：
//   1) refresh_token 自动续期 —— 凭据文件 ~/.config/quotahive/sensenova-token.json
//      （或 SENSENOVA_REFRESH_TOKEN 种子），每 3 小时纯 HTTP 换新，见 src/sensenova-auth.ts
//   2) <base>_CONSOLE_TOKEN —— 控制台 OIDC JWT（TTL 3 小时，未配置续期时的静态兜底）
//   3) <base>_API_KEY —— sk- 模型 Key（额度接口不接受，仅作兼容回退）
// fixture 替身先行（fixtures/sensenova-pool-usage.json 为真实捕获响应）。
import { readFileSync } from 'node:fs'
import { getSenseNovaAccessToken, refreshSenseNovaToken } from '../sensenova-auth.js'
import type { AccountConfig, QuotaSnapshot, QuotaWindow } from '../types.js'

const POOL_USAGE_URL = 'https://platform.sensenova.cn/lite/console/v1/tokenplan/pool-usage'

const num = (v: unknown): number | undefined => {
  if (typeof v === 'number' && Number.isFinite(v)) return v
  if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) return Number(v)
  return undefined
}

interface PoolWindow {
  limit?: unknown
  used?: unknown
  reset_at?: unknown
}

interface Pool {
  id?: unknown
  name?: unknown
  pool_type?: unknown
  window_5h?: PoolWindow
  window_7d?: PoolWindow
}

/** poolFilter 匹配：pool_type / id / name 任一包含子串（不区分大小写）；无匹配 → 第一个池。 */
function pickPool(pools: Pool[], poolFilter: string | undefined): Pool | undefined {
  if (!poolFilter) return pools[0]
  const f = poolFilter.toLowerCase()
  return (
    pools.find((p) => String(p.pool_type ?? '').toLowerCase().includes(f)) ??
    pools.find((p) => String(p.id ?? '').toLowerCase().includes(f)) ??
    pools.find((p) => String(p.name ?? '').toLowerCase().includes(f)) ??
    pools[0]
  )
}

function windowFrom(pw: PoolWindow | undefined, kind: QuotaWindow['kind']): QuotaWindow | null {
  const used = num(pw?.used)
  const limit = num(pw?.limit)
  if (used === undefined || limit === undefined || limit <= 0) return null
  const resetEpoch = num(pw?.reset_at)
  return {
    kind,
    usedPercent: Math.min(100, Math.max(0, (used / limit) * 100)),
    ...(resetEpoch !== undefined && resetEpoch > 0
      ? { resetsAt: new Date(resetEpoch * 1000).toISOString() }
      : {}),
  }
}

/**
 * 解析 pool-usage 响应 → 选定池的快照（session=5h，weekly=7d）。
 * 池没有可用窗口（limit/used 缺失）→ 抛错（上层转 502）。
 */
export function parseSenseNovaPools(
  resp: unknown,
  opts: { poolFilter?: string; checkedAt: string },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const pools = (resp as { pools?: Pool[] } | undefined)?.pools
  if (!Array.isArray(pools) || pools.length === 0) {
    throw new Error('pool-usage 响应缺少 pools 数组（响应结构可能已变化）')
  }
  const pool = pickPool(pools, opts.poolFilter)
  const windows = [windowFrom(pool?.window_5h, 'session'), windowFrom(pool?.window_7d, 'weekly')].filter(
    (w): w is QuotaWindow => w !== null,
  )
  if (windows.length === 0) {
    throw new Error(`积分池 "${String(pool?.name ?? pool?.id ?? '?')}" 缺少可用的 5h/7d 窗口字段`)
  }
  return {
    platform: 'sensenova',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows,
  }
}

async function fetchPoolUsage(
  bearer: string,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const res = await fetchImpl(POOL_USAGE_URL, {
    headers: { authorization: `Bearer ${bearer}` },
  })
  if (res.status === 401 || res.status === 403) {
    const err = new Error(`AUTH:${res.status}`)
    err.name = 'SenseNovaAuth'
    throw err
  }
  if (!res.ok) {
    throw new Error(`商汤 pool-usage HTTP ${res.status}`)
  }
  return res.json()
}

export async function collectSenseNova(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  const checkedAt = new Date().toISOString()
  try {
    let resp: unknown
    if (account.fixture) {
      // fixture 替身：pool-usage 响应本身，或包一层 { poolUsage: <响应> }
      const parsed = JSON.parse(readFileSync(account.fixture, 'utf8')) as Record<string, unknown>
      resp = parsed['poolUsage'] ?? parsed
    } else {
      const base = account.credentialEnv ?? 'SENSENOVA'
      type Candidate = {
        label: string
        value: string
        /** 凭据被拒时强制续期，返回新 token；无自动续期能力则省略。 */
        renew?: () => Promise<string | null>
      }
      const candidates: Candidate[] = []
      const authErrors: string[] = []

      // 优先：refresh_token 自动续期（两个商汤账号共用一份，single-flight 去重）
      try {
        const auto = await getSenseNovaAccessToken(fetchImpl)
        if (auto) {
          candidates.push({
            label: 'refresh_token 自动续期',
            value: auto,
            renew: () => refreshSenseNovaToken(fetchImpl),
          })
        }
      } catch (err) {
        authErrors.push(`refresh_token 续期 → ${err instanceof Error ? err.message : String(err)}`)
      }

      for (const env of [`${base}_CONSOLE_TOKEN`, `${base}_API_KEY`]) {
        const value = process.env[env]
        if (value !== undefined) candidates.push({ label: env, value })
      }

      if (candidates.length === 0) {
        throw new Error(
          authErrors.length > 0
            ? `商汤凭据不可用（${authErrors.join('；')}）。重新注入 refresh_token：npm run sensenova:token -- <refresh_token>`
            : `缺少商汤凭据：请注入 refresh_token（npm run sensenova:token -- <refresh_token>）或设置 ${base}_CONSOLE_TOKEN`,
        )
      }

      resp = await (async () => {
        for (const c of candidates) {
          try {
            return await fetchPoolUsage(c.value, fetchImpl)
          } catch (err) {
            if (!(err instanceof Error && err.name === 'SenseNovaAuth')) throw err
            const status = err.message.slice(5)
            authErrors.push(`${c.label} → HTTP ${status}`)
            if (!c.renew) continue // 该凭据被拒，尝试下一个
            // 自动续期凭据：强制刷新一次再重试，refresh_token 可能被服务端提前作废
            try {
              const next = await c.renew()
              if (next) return await fetchPoolUsage(next, fetchImpl)
            } catch (renewErr) {
              authErrors.push(`续期重试 → ${renewErr instanceof Error ? renewErr.message : String(renewErr)}`)
            }
          }
        }
        throw new Error(
          `商汤凭据全部被拒（${authErrors.join('；')}）。重新注入 refresh_token：npm run sensenova:token -- <refresh_token>`,
        )
      })()
    }

    return {
      id: account.id,
      label: account.label,
      ...parseSenseNovaPools(resp, { poolFilter: account.poolFilter, checkedAt }),
    }
  } catch (err) {
    return {
      id: account.id,
      label: account.label,
      platform: 'sensenova',
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      checkedAt,
      windows: [],
    }
  }
}
