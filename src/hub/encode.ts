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
      type: 'USAGE_PERIOD_TYPE_MONTHLY' | 'USAGE_PERIOD_TYPE_WEEKLY'
      start: string
      end: string
    }
  }
}

const DAY_MS = 24 * 60 * 60 * 1000

/**
 * xai 形状只装得下一个窗口：月度优先，其次周度，通用 period 按月度展示。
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
      const spanMs = window.kind === 'weekly' ? 7 * DAY_MS : 30 * DAY_MS
      config.currentPeriod = {
        type: window.kind === 'weekly' ? 'USAGE_PERIOD_TYPE_WEEKLY' : 'USAGE_PERIOD_TYPE_MONTHLY',
        start: new Date(end.getTime() - spanMs).toISOString(),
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
  extra_usage: null
  limits: Array<unknown>
}

/**
 * claude 形状：5 小时滚动窗口 + 7 天窗口（PLAN §2.5）。
 * session → five_hour，weekly → seven_day；两者都没有（如纯月度快照）→ null，上层 502。
 * utilization 是 0–100 的【已用】百分比；resets_at 缺失时按官方语义填 null。
 */
export function encodeClaude(snapshot: QuotaSnapshot): ClaudeUsage | null {
  const session = snapshot.windows.find((w) => w.kind === 'session')
  const weekly = snapshot.windows.find((w) => w.kind === 'weekly')
  if (!session && !weekly) return null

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
  return usage
}

function clampPercent(value: number): number {
  if (!Number.isFinite(value)) return 0
  return Math.min(100, Math.max(0, value))
}
