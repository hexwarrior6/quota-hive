// 商汤日日新 Token Plan 插件（plugins/sensenova/index.ts）
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  parseNum,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../src/kit.js'
import { getSenseNovaAccessToken, refreshSenseNovaToken } from './auth.js'

const POOL_USAGE_URL = 'https://platform.sensenova.cn/lite/console/v1/tokenplan/pool-usage'
const MANIFEST_META = {
  id: 'sensenova',
  name: '商汤',
  monogram: '商',
  platform: 'sensenova',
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

function pickPool(pools: Pool[], poolFilter: string | undefined): Pool | undefined {
  if (!poolFilter) return pools[0]
  const f = poolFilter.toLowerCase()
  return (
    pools.find((p) => String(p.pool_type ?? '').toLowerCase().includes(f)) ??
    pools.find((p) => String(p.id ?? '').toLowerCase().includes(f)) ??
    pools.find((p) => String(p.name ?? '').toLowerCase().includes(f))
  )
}

function windowFrom(
  pw: PoolWindow | undefined,
  kind: QuotaWindow['kind'],
  label: string,
  periodMs?: number,
): QuotaWindow | null {
  const used = parseNum(pw?.used)
  const limit = parseNum(pw?.limit)
  if (used === undefined || limit === undefined || limit <= 0) return null
  const resetEpoch = parseNum(pw?.reset_at)
  return {
    kind,
    label,
    usedPercent: clampPercent((used / limit) * 100),
    ...(resetEpoch !== undefined && resetEpoch > 0
      ? { resetsAt: new Date(resetEpoch * 1000).toISOString() }
      : {}),
    ...(periodMs !== undefined ? { periodMs } : {}),
  }
}

export function parseSenseNovaPools(
  resp: unknown,
  opts: { poolFilter?: string; checkedAt: string },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const pools = (resp as { pools?: Pool[] } | undefined)?.pools
  if (!Array.isArray(pools) || pools.length === 0) {
    throw new Error('pool-usage 响应缺少 pools 数组（响应结构可能已变化）')
  }
  const pool = pickPool(pools, opts.poolFilter)
  if (!pool) throw new Error(`商汤响应中找不到指定的积分池 "${opts.poolFilter}"`)
  const windows = [
    windowFrom(pool?.window_5h, 'session', '5小时额度', 5 * 3_600_000),
    windowFrom(pool?.window_7d, 'weekly', '周额度', 7 * 86_400_000),
  ].filter((w): w is QuotaWindow => w !== null)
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

async function fetchPoolUsage(bearer: string, fetchImpl: typeof fetch): Promise<unknown> {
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

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let resp: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      resp = fixtureData['poolUsage'] ?? fixtureData
    } else {
      const base = account.credentialEnv ?? 'SENSENOVA'
      type Candidate = {
        label: string
        value: string
        renew?: () => Promise<string | null>
      }
      const candidates: Candidate[] = []
      const authErrors: string[] = []

      try {
        const auto = await getSenseNovaAccessToken(ctx.unscopedFetch)
        if (auto) {
          candidates.push({
            label: 'refresh_token 自动续期',
            value: auto,
            renew: () => refreshSenseNovaToken(ctx.unscopedFetch),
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
            return await fetchPoolUsage(c.value, ctx.fetch)
          } catch (err) {
            if (!(err instanceof Error && err.name === 'SenseNovaAuth')) throw err
            const status = err.message.slice(5)
            authErrors.push(`${c.label} → HTTP ${status}`)
            if (!c.renew) continue
            try {
              const next = await c.renew()
              if (next) return await fetchPoolUsage(next, ctx.fetch)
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

    const poolFilter = str(account.params?.['poolFilter'])
    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseSenseNovaPools(resp, { poolFilter, checkedAt: ctx.checkedAt }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectSenseNova(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
