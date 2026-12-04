// 快照工具：collector 抛错时统一转成 status: 'error' 的快照。
// 单账号失败不应该影响整份额度列表，HTTP 层照常返回 200。
import type { AccountConfig, QuotaSnapshot } from './types.js'

export function errorSnapshot(
  account: AccountConfig,
  err: unknown,
  checkedAt: string,
): QuotaSnapshot {
  return {
    id: account.id,
    label: account.label,
    platform: account.collector,
    status: 'error',
    message: err instanceof Error ? err.message : String(err),
    checkedAt,
    windows: [],
  }
}
