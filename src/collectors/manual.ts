// manual collector（docs/PLAN.md §4.5"静态配置 / 本地计数兜底"）。
// 用途：还没实测出额度接口的平台（七牛云 / 商汤）先在 T3 里"亮个相"，
// 数据来自 config.yaml 的 staticWindows（占位假数据）。阶段 4/5 换成真 collector。
import type { AccountConfig, QuotaSnapshot } from '../types.js'

export function collectManual(account: AccountConfig): QuotaSnapshot {
  if (!account.staticWindows?.length) {
    throw new Error(`manual collector 需要为账号 "${account.id}" 配置 staticWindows`)
  }
  return {
    id: account.id,
    label: account.label,
    platform: account.label,
    status: 'ok',
    checkedAt: new Date().toISOString(),
    windows: account.staticWindows,
  }
}
