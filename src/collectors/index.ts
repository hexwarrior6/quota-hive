// 上游适配层（docs/PLAN.md §4.2 collectors/）：每平台一个 adapter，统一产出 QuotaSnapshot。
// 已接入：copilot（真实 HTTP，fixture 兜底）/ qiniu（真实 HTTP，fixture 兜底）/
//         sensenova（真实 HTTP，fixture 兜底，阶段 5）/ manual（静态占位）。
// 按 account.collector 分发；新平台 = 在这里注册一个 adapter。
import type { AccountConfig, QuotaSnapshot } from '../types.js'
import { collectCopilot } from './copilot.js'
import { collectManual } from './manual.js'
import { collectQiniu } from './qiniu.js'
import { collectSenseNova } from './sensenova.js'

const REGISTRY: Record<string, (account: AccountConfig) => Promise<QuotaSnapshot> | QuotaSnapshot> = {
  copilot: collectCopilot,
  manual: collectManual,
  qiniu: collectQiniu,
  sensenova: collectSenseNova,
}

export async function collect(account: AccountConfig): Promise<QuotaSnapshot> {
  const collector = REGISTRY[account.collector]
  if (!collector) {
    throw new Error(`未知 collector "${account.collector}"（可用：${Object.keys(REGISTRY).join(' / ')}）`)
  }
  return collector(account)
}
