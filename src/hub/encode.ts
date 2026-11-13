// QuotaSnapshot → T3 可读的官方响应形状（docs/PLAN.md §2.5）。
// 已实现：xai（月度/周度单窗口）、claude（5h + 周双窗口，为诊断 T3 渲染条件提前实现）。
// 待实现：codex 形状（后续阶段）。
import type { QuotaSnapshot, QuotaWindow } from '../types.js'

export type ShapeName = 'xai' | 'claude' | 'codex'

/**
 * T3 请求哪个 url 由它在 auth-files 里看到的 provider 决定；
 * 我们反向用 url 判定它要哪种形状。url 只判形状，一次对外请求都不发（PLAN §4.2）。
 */
export function detectShape(url: string): ShapeName | null {
  let hostname: string
  try {
    hostname = new URL(url).hostname
  } catch {
    return null
  }
  if (hostIs(hostname, 'grok.com')) return 'xai'
  if (hostIs(hostname, 'anthropic.com')) return 'claude'
  if (hostIs(hostname, 'chatgpt.com')) return 'codex'
  return null
}

function hostIs(hostname: string, domain: string): boolean {
  // endsWith 前补点，避免 notgrok.com 误判成 grok.com
  return hostname === domain || hostname.endsWith(`.${domain}`)
}

export interface XaiUsage {
  config: {
    creditUsagePercent: number
    currentPeriod?: {
      type: 'USAGE_PERIOD_TYPE_MONTHLY' | 'USAGE_PERIOD_TYPE_WEEKLY' | 'USAGE_PERIOD_TYPE_DAILY'
      start: string
      end: string
    }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * xai 形状只装得下一个窗口：月度优先，其次周度，通用 period 最后。
 * kind 映射（T3 grokUsageResponseToLimits）：MONTHLY→"Monthly"、WEEKLY→"Weekly"、
 * 其他后缀→kind "other"，行标题写死 "Subscription" —— period 窗口（如七牛云每日额度）
 * 借 DAILY 后缀落在这一行，行名不完美但重置倒计时（currentPeriod.end）准确。
 * 没有可用窗口（如纯余额型平台）→ null，上层据此返回 502 让 T3 标 unavailable。
 */
export function encodeXai(snapshot: QuotaSnapshot): XaiUsage | null {
  const window = pickXaiWindow(snapshot)
  if (!window) return null

  const config: XaiUsage['config'] = {
    // creditUsagePercent 是 0–100 的【已用】百分比，T3 显示剩余 = 100 − used
    creditUsagePercent: clampPercent(window.usedPercent),
  }

  if (window.resetsAt) {
    const end = new Date(window.resetsAt)
    if (!Number.isNaN(end.getTime())) {
      // end 用作 T3 的重置时间；start 只是回填展示，取 end 往前推一个窗口
      const spanDays = window.kind === 'weekly' ? 7 : window.kind === 'period' ? 1 : 30
      config.currentPeriod = {
        type:
          window.kind === 'weekly'
            ? 'USAGE_PERIOD_TYPE_WEEKLY'
            : window.kind === 'monthly'
              ? 'USAGE_PERIOD_TYPE_MONTHLY'
              : 'USAGE_PERIOD_TYPE_DAILY',
        start: new Date(end.getTime() - spanDays * DAY_MS).toISOString(),
        end: end.toISOString(),
      }
    }
  }
  return { config }
}

function pickXaiWindow(snapshot: QuotaSnapshot): QuotaWindow | null {
  for (const kind of ['monthly', 'weekly', 'period'] as const) {
    const found = snapshot.windows.find((w) => w.kind === kind)
    if (found) return found
  }
  return null
}

export interface ClaudeUsage {
  five_hour?: { utilization: number; resets_at: string | null }
  seven_day?: { utilization: number; resets_at: string | null }
  extra_usage:
    | null
    | {
        is_enabled: boolean
        monthly_limit: number | null
        used_credits: number | null
        utilization: number | null
      }
  limits: Array<unknown>
}

/**
 * claude 形状（PLAN §2.5）：
 *   session → five_hour（T3 "Session" 行，正牌 5h 槽位）
 *   weekly  → seven_day（"Weekly" 行）
 *   monthly → extra_usage（"Monthly spend" 行——claude 形状里唯一的月度槽位，
 *             T3 经 readSpendPercent 的 extra_usage.utilization 路径读取）
 * utilization 是 0–100 的【已用】百分比；resets_at 缺失时按官方语义填 null。
 * 注意：extra_usage 的四个字段在 T3 的 Struct 里都是必填（值可为 null），
 * 缺 monthly_limit/used_credits 会导致整个响应解码失败 → 探测失败 → 账号隐身。
 * Monthly spend 行不携带重置时间（T3 的 extra_usage 路径不读 resets）。
 */
export function encodeClaude(snapshot: QuotaSnapshot): ClaudeUsage | null {
  const session = snapshot.windows.find((w) => w.kind === 'session')
  const weekly = snapshot.windows.find((w) => w.kind === 'weekly')
  const monthly = snapshot.windows.find((w) => w.kind === 'monthly')
  if (!session && !weekly && !monthly) return null

  const usage: ClaudeUsage = { extra_usage: null, limits: [] }
  if (session) {
    usage.five_hour = {
      utilization: clampPercent(session.usedPercent),
      resets_at: session.resetsAt ?? null,
    }
  }
  if (weekly) {
    usage.seven_day = {
      utilization: clampPercent(weekly.usedPercent),
      resets_at: weekly.resetsAt ?? null,
    }
  }
  if (monthly) {
    usage.extra_usage = {
      is_enabled: true,
      monthly_limit: null,
      used_credits: null,
      utilization: clampPercent(monthly.usedPercent),
    }
  }
  return usage
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}
