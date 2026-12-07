// OpenRouter 插件（plugins/openrouter/index.ts）
// 数据源：GET https://openrouter.ai/api/v1/key → data.free_model_daily_requests
// 免费模型请求数按 UTC 日计数，每日 00:00 UTC 重置（北京时间 08:00）。
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../src/kit.js'

const KEY_URL = 'https://openrouter.ai/api/v1/key'
const MANIFEST_META = {
  id: 'openrouter',
  name: 'OpenRouter',
  monogram: 'OR',
  platform: 'openrouter',
}

/** 下一个 UTC 零点：免费模型每日请求计数按 UTC 日重置。 */
function nextUtcMidnight(now: Date): string {
  const next = new Date(now)
  next.setUTCHours(24, 0, 0, 0)
  return next.toISOString()
}

export function parseOpenRouterKeyResponse(
  payload: unknown,
  opts: { checkedAt: string; now: Date },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const data = (payload as { data?: Record<string, unknown> } | null)?.data
  const daily = data?.['free_model_daily_requests'] as Record<string, unknown> | undefined
  const used = num(daily?.['used'])
  const limit = num(daily?.['limit'])
  if (used === undefined || limit === undefined || limit <= 0) {
    throw new Error('OpenRouter /api/v1/key 响应缺少有效的 free_model_daily_requests.used/limit')
  }

  const windows: QuotaWindow[] = [
    {
      kind: 'period',
      label: '免费模型每日请求',
      usedPercent: clampPercent((used / limit) * 100),
      resetsAt: nextUtcMidnight(opts.now),
      periodMs: 86_400_000,
    },
  ]

  // limit_remaining 是 Key 的美元信用余额，独立于免费请求数。
  // limit=0/null 表示 Key 没有信用额度（纯免费模型账号），此时 0 USD 余额卡是噪声，不展示。
  const keyLimit = num(data?.['limit'])
  const credits = num(data?.['limit_remaining'])
  const balance =
    keyLimit !== undefined && keyLimit > 0 && credits !== undefined
      ? { value: credits, currency: 'USD' }
      : undefined

  return {
    platform: 'openrouter',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows,
    ...(balance ? { balance } : {}),
  }
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let payload: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      payload = fixtureData['key'] ?? fixtureData
    } else {
      const key = ctx.requireEnv('OpenRouter 控制台创建的 API Key')
      const res = await ctx.fetch(KEY_URL, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      })
      if (res.status === 401 || res.status === 403) {
        throw new Error(`OpenRouter API Key 无效或无权查询（HTTP ${res.status}）`)
      }
      if (!res.ok) {
        throw new Error(`OpenRouter /api/v1/key HTTP ${res.status}`)
      }
      payload = await res.json()
    }

    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseOpenRouterKeyResponse(payload, {
        checkedAt: ctx.checkedAt,
        now: ctx.now,
      }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectOpenRouter(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
