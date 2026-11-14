// manual collector（docs/PLAN.md §4.5"静态配置 / 本地计数兜底"）。
// 用途：还没实测出额度接口的平台先在 T3 里"亮个相"，数据来自 config.yaml 的 staticWindows。
// resetsAt 支持 ISO 时间，或占位 token（解析逻辑见 resetTime.ts）：
//   "+Nh"/"+Nd" —— 滚动（每次采集从当前时刻起算）
//   "midnight"  —— 下一个本地零点（每日零点刷新的配额）
// 避免静态日期过期后 T3 显示负倒计时。阶段 4/5 换成真 collector。
import type { AccountConfig, QuotaSnapshot, QuotaWindow } from '../types.js'
import { resolveResetsAt } from './resetTime.js'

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
