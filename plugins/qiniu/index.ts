// 七牛云 AI 大模型推理插件（plugins/qiniu/index.ts）
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  resolveResetsAt,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
} from '../../src/kit.js'

const HOST = 'api.qnaigc.com'
const KTOKEN_MULTIPLIER = 1000
const MANIFEST_META = {
  id: 'qiniu',
  name: '七牛云',
  monogram: '七',
  platform: 'qiniu',
}

function todayShanghai(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now)
}

interface UsageEntry {
  id?: string
  name?: string
  items?: Array<{ name?: string; unit?: string; total?: unknown }>
}

function tokensUsedToday(usageData: unknown, modelFilter: string | undefined): number {
  const entries = Array.isArray(usageData) ? (usageData as UsageEntry[]) : []
  let kTokens = 0
  for (const entry of entries) {
    if (
      modelFilter &&
      !String(entry.id ?? '').includes(modelFilter) &&
      !String(entry.name ?? '').includes(modelFilter)
    ) {
      continue
    }
    for (const item of entry.items ?? []) {
      kTokens += num(item?.total) ?? 0
    }
  }
  return kTokens * KTOKEN_MULTIPLIER
}

export function parseQiniuTokenUsage(
  usageResp: unknown,
  opts: { dailyTokenLimit: number; modelFilter?: string; checkedAt: string; now: Date },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const data = (usageResp as { data?: unknown } | undefined)?.data
  const tokensUsed = tokensUsedToday(data, opts.modelFilter)
  const usedPercent = clampPercent((tokensUsed / opts.dailyTokenLimit) * 100)
  return {
    platform: 'qiniu',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows: [{ kind: 'period', usedPercent, resetsAt: resolveResetsAt('midnight', opts.now) }],
  }
}

async function usageGet(
  query: string,
  apiKey: string,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const res = await fetchImpl(`https://${HOST}/v3/stat/usage?${query}`, {
    headers: { authorization: `Bearer ${apiKey}` },
  })
  if (!res.ok) {
    throw new Error(`七牛云 /v3/stat/usage HTTP ${res.status}`)
  }
  const body = (await res.json()) as { status?: boolean; error?: string; data?: unknown }
  if (body.status !== true) {
    throw new Error(`七牛云用量接口返回失败：${body.error ?? 'unknown'}`)
  }
  return body
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    const dailyTokenLimit = num(account.params?.['dailyTokenLimit'])
    if (!dailyTokenLimit || dailyTokenLimit <= 0) {
      throw new Error(
        `账号 "${account.id}" 缺少 dailyTokenLimit（活动每日免费 Token 额度是赠送配置，不走 API，需在 config.yaml 配置）`,
      )
    }
    const modelFilter = str(account.params?.['modelFilter'])

    let usageResp: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      usageResp = fixtureData['usage'] ?? fixtureData
    } else {
      const apiKey = ctx.requireEnv('七牛 AI 推理的模型调用 Key，sk- 开头')
      const today = todayShanghai(ctx.now)
      const query = `granularity=day&start=${encodeURIComponent(`${today}T00:00:00+08:00`)}&end=${encodeURIComponent(`${today}T23:59:59+08:00`)}`
      usageResp = await usageGet(query, apiKey, ctx.fetch)
    }

    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseQiniuTokenUsage(usageResp, {
        dailyTokenLimit,
        modelFilter,
        checkedAt: ctx.checkedAt,
        now: ctx.now,
      }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectQiniu(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
