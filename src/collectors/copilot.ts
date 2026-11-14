// GitHub Copilot collector（docs/PLAN.md §3 Copilot 行）。
// 数据源：GET https://api.github.com/copilot_internal/user（未公开接口，字段已多方印证）。
// PLAN 已确认的关键约束：
//   - 只认 gh auth login / Copilot 登录产生的 gho_ OAuth token，普通 PAT 会 403
//   - 鉴权头是 `Authorization: token <token>`（不是 Bearer）
//   - unlimited: true 是"无限额度"哨兵值，不能当 100% 已用
//   - 上游有频控；401/403 不自动重试（负缓存兜住，见 cache.ts）
// 阶段 2 起解析与 fixture 链路可用；阶段 4 追加真实 HTTP：
//   account.fixture 存在 → 读 fixture（离线兜底）；否则用 COPILOT_TOKEN 环境变量发起真实请求。
//   凭据不索取/不落盘/不回显——用户自己放进 .env。
import { readFileSync } from 'node:fs'
import type { AccountConfig, QuotaSnapshot } from '../types.js'

const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'

const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined
const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)
const clampPercent = (v: number): number =>
  Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0

/**
 * 解析 copilot_internal/user 响应。coding quota = quota_snapshots.premium_interactions，
 * 按月重置 → monthly 窗口（xai 形状）。
 * 百分比优先级：percent_remaining → quota_remaining → entitlement/remaining 换算。
 */
export function parseCopilotUser(
  payload: unknown,
  checkedAt: string,
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const root = (payload ?? null) as Record<string, unknown> | null
  const snapshots = root?.['quota_snapshots'] as Record<string, unknown> | undefined
  const premium = snapshots?.['premium_interactions'] as Record<string, unknown> | undefined
  if (!premium) {
    return {
      platform: 'github-copilot',
      status: 'error',
      message: '上游响应缺少 quota_snapshots.premium_interactions',
      checkedAt,
      windows: [],
    }
  }

  let usedPercent: number
  if (premium['unlimited'] === true) {
    usedPercent = 0 // 无限额度哨兵值：不能拿数字硬算，按满额展示
  } else {
    const percentRemaining =
      num(premium['percent_remaining']) ??
      num(premium['quota_remaining']) ??
      (num(premium['entitlement']) !== undefined && num(premium['remaining']) !== undefined
        ? (num(premium['remaining'])! / num(premium['entitlement'])!) * 100
        : undefined)
    if (percentRemaining === undefined) {
      return {
        platform: 'github-copilot',
        status: 'error',
        message: 'premium_interactions 缺少可用的额度字段（percent_remaining / quota_remaining / entitlement+remaining）',
        checkedAt,
        windows: [],
      }
    }
    usedPercent = clampPercent(100 - percentRemaining)
  }

  // 月重置时间：PLAN 记录在顶层 quota_reset_date_utc；兼容快照内的 quota_reset_date
  const resetRaw = str(root?.['quota_reset_date_utc']) ?? str(premium['quota_reset_date'])
  const resetsAt =
    resetRaw !== undefined && !Number.isNaN(Date.parse(resetRaw))
      ? new Date(resetRaw).toISOString()
      : undefined

  return {
    platform: 'github-copilot',
    status: 'ok',
    checkedAt,
    windows: [{ kind: 'monthly', usedPercent, resetsAt }],
  }
}

/** 阶段 4：真实 HTTP 已接。account.fixture 存在 → fixture 兜底（离线/测试）；
 *  否则读 credentialEnv 指向的 COPILOT_TOKEN 发起真实请求。 */
export async function collectCopilot(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  const checkedAt = new Date().toISOString()
  try {
    let payload: unknown
    if (account.fixture) {
      payload = JSON.parse(readFileSync(account.fixture, 'utf8'))
    } else {
      const envName = account.credentialEnv
      if (!envName) {
        throw new Error('copilot collector 需要 credentialEnv（gho_ token 的环境变量名，如 COPILOT_TOKEN）')
      }
      const token = process.env[envName]
      if (!token) {
        throw new Error(`缺少环境变量 ${envName}（GitHub Copilot 的 gho_ OAuth token，gh auth login 产生）`)
      }
      const res = await fetchImpl(COPILOT_USER_URL, {
        headers: {
          authorization: `token ${token}`, // PLAN §3：token 前缀，不是 Bearer
          'user-agent': 't3-quota-bridge', // GitHub API 强制要求 User-Agent
          accept: 'application/vnd.github+json',
        },
      })
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `GitHub 拒绝了凭据（HTTP ${res.status}）：需要 gh auth login 产生的 gho_ OAuth token（普通 PAT 或过期 token 会 403）`,
        )
      }
      if (!res.ok) {
        throw new Error(`GitHub copilot_internal/user HTTP ${res.status}`)
      }
      payload = await res.json()
    }
    return { id: account.id, label: account.label, ...parseCopilotUser(payload, checkedAt) }
  } catch (err) {
    return {
      id: account.id,
      label: account.label,
      platform: 'github-copilot',
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      checkedAt,
      windows: [],
    }
  }
}
