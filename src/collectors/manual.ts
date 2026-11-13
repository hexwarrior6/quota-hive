// manual collector（docs/PLAN.md §4.5"静态配置 / 本地计数兜底"）。
// 用途：还没实测出额度接口的平台先在 T3 里"亮个相"，数据来自 config.yaml 的 staticWindows。
// resetsAt 支持 ISO 时间，或占位 token：
//   "+Nh"/"+Nd" —— 滚动（每次采集从当前时刻起算）
//   "midnight"  —— 下一个本地零点（每日零点刷新的配额，如七牛云）
// 避免静态日期过期后 T3 显示负倒计时。阶段 4/5 换成真 collector。
import type { AccountConfig, QuotaSnapshot, QuotaWindow } from '../types.js'

const ROLLING_RESET_RE = /^\+(\d+)([hd])$/

function resolveResetsAt(value: string, now: Date): string {
  if (value === 'midnight') {
    const next = new Date(now)
    next.setHours(24, 0, 0, 0) // 下一个本地零点（每日零点刷新的配额）
    return next.toISOString()
  }
  const m = ROLLING_RESET_RE.exec(value)
  if (!m) return value // ISO 原样（config 校验已保证合法）
  const ms = Number(m[1]) * (m[2] === 'd' ? 24 : 1) * 60 * 60 * 1000
  return new Date(now.getTime() + ms).toISOString()
}

export function collectManual(account: AccountConfig): QuotaSnapshot {
  if (!account.staticWindows?.length) {
    throw new Error(`manual collector 需要为账号 "${account.id}" 配置 staticWindows`)
  }
  const now = new Date()
  const windows: QuotaWindow[] = account.staticWindows.map((w) => ({
    ...w,
    ...(w.resetsAt ? { resetsAt: resolveResetsAt(w.resetsAt, now) } : {}),
  }))
  return {
    id: account.id,
    label: account.label,
    platform: account.label,
    status: 'ok',
    checkedAt: now.toISOString(),
    windows,
  }
}
