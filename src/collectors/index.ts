// 上游适配层（docs/PLAN.md §4.2 collectors/）：每平台一个 adapter，统一产出 QuotaSnapshot。
// 已接入：copilot（阶段 2，fixture 替身，真实上游待接）/ manual（静态占位）/
//         qiniu（阶段 4，真实接口已就位，fixture 替身先行，凭据就位后走真实 HTTP）。
// 按 account.collector 分发；新平台 = 在这里注册一个 adapter。
import type { AccountConfig, QuotaSnapshot } from '../types.js'
import { collectCopilot } from './copilot.js'
import { collectManual } from './manual.js'
import { collectQiniu } from './qiniu.js'

const REGISTRY: Record<string, (account: AccountConfig) => Promise<QuotaSnapshot> | QuotaSnapshot> = {
  copilot: collectCopilot,
  manual: collectManual,
  qiniu: collectQiniu,
}

export async function collect(account: AccountConfig): Promise<QuotaSnapshot> {
  const collector = REGISTRY[account.collector]
  if (!collector) {
    throw new Error(`未知 collector "${account.collector}"（可用：${Object.keys(REGISTRY).join(' / ')}）`)
  }
  return collector(account)
}
