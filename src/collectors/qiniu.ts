// 七牛云 AI 大模型推理 collector（docs/archive/PLAN-t3.md §3 七牛云行）。
// 额度模型（控制台模型页确认）：Conatus Free 限时免费模型（qiniu/conatus-free，活动至 11 月底），
// 仅消耗"活动每日免费 Token 额度"（1 亿 token/天，每日零点重置；不足直接拒绝请求，
// 不扣余额/资源包/订阅）。该赠送上限不走 API —— 剩余 = 配置的每日 Token 总额 − 官方用量接口的当日消耗。
// 数据源：GET https://api.qnaigc.com/v3/stat/usage?granularity=day&start=<today>&end=<today>
//        Authorization: Bearer <sk- API Key>（模型调用 Key，与 Claude Code 同一把）
// 官方提示"当天数据可能存在延迟"——剩余量可能滞后数小时；重置倒计时不受影响。
// 凭据：一个环境变量（config 的 credentialEnv 直接是变量名，如 QINIU_API_KEY）。
// fixture 替身先行；用户把 QINIU_API_KEY 放进 .env 并去掉 fixture 后走真实 HTTP。
import { readFileSync } from 'node:fs'
import type { AccountConfig, QuotaSnapshot } from '../types.js'
import { resolveResetsAt } from './resetTime.js'

const HOST = 'api.qnaigc.com'

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

/** 当天日期（Asia/Shanghai， allowances 按北京时间零点重置） */
function todayShanghai(now: Date): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Shanghai' }).format(now)
}

interface UsageEntry {
  id?: string
  name?: string
  items?: Array<{ name?: string; unit?: string; total?: unknown }>
}

/** 从 usage 响应统计当日 token 消耗（items[].total 单位 kToken；modelFilter 为模型 id/名称子串，可省） */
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

const KTOKEN_MULTIPLIER = 1000

/**
 * 解析"配置的每日 Token 总额 − 当日消耗" → 每日额度快照（kind:"period"，重置=本地零点）。
 * @param usageResp /v3/stat/usage 响应 JSON（Bearer 模式：data 为模型数组）
 */
export function parseQiniuTokenUsage(
  usageResp: unknown,
  opts: { dailyTokenLimit: number; modelFilter?: string; checkedAt: string; now: Date },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const data = (usageResp as { data?: unknown } | undefined)?.data
  const tokensUsed = tokensUsedToday(data, opts.modelFilter)
  const usedPercent = Math.min(100, Math.max(0, (tokensUsed / opts.dailyTokenLimit) * 100))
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

export async function collectQiniu(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  const checkedAt = new Date().toISOString()
  const now = new Date()
  try {
    if (!account.dailyTokenLimit || account.dailyTokenLimit <= 0) {
      throw new Error(
        `账号 "${account.id}" 缺少 dailyTokenLimit（活动每日免费 Token 额度是赠送配置，不走 API，需在 config.yaml 配置）`,
      )
    }

    let usageResp: unknown
    if (account.fixture) {
      // fixture 替身：文件可以是 usage 接口响应本身，或包一层 { usage: <响应> }
      const parsed = JSON.parse(readFileSync(account.fixture, 'utf8')) as Record<string, unknown>
      usageResp = parsed['usage'] ?? parsed
    } else {
      const envName = account.credentialEnv
      if (!envName) {
        throw new Error('qiniu collector 需要 credentialEnv（sk- API Key 的环境变量名，如 QINIU_API_KEY）')
      }
      const apiKey = process.env[envName]
      if (!apiKey) {
        throw new Error(`缺少环境变量 ${envName}（七牛 AI 推理的模型调用 Key，sk- 开头）`)
      }
      const today = todayShanghai(now)
      const query = `granularity=day&start=${encodeURIComponent(`${today}T00:00:00+08:00`)}&end=${encodeURIComponent(`${today}T23:59:59+08:00`)}`
      usageResp = await usageGet(query, apiKey, fetchImpl)
    }

    return {
      id: account.id,
      label: account.label,
      ...parseQiniuTokenUsage(usageResp, {
        dailyTokenLimit: account.dailyTokenLimit,
        modelFilter: account.modelFilter,
        checkedAt,
        now,
      }),
    }
  } catch (err) {
    return {
      id: account.id,
      label: account.label,
      platform: 'qiniu',
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      checkedAt,
      windows: [],
    }
  }
}
