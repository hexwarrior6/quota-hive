// 上游适配层（docs/PLAN.md §4.2 collectors/）：每平台一个 adapter，
// 统一产出 QuotaSnapshot。阶段 1 只有协议骨架，还没有任何真实 collector，
// 所以一律抛错 → api-call 对每个账号返回 502（T3 标 unavailable）。
// 阶段 2 起在这里按 account.collector 分发到具体实现（copilot / manual / …）。
import type { AccountConfig, QuotaSnapshot } from '../types.js'

export async function collect(account: AccountConfig): Promise<QuotaSnapshot> {
  throw new Error(`collector "${account.collector}" 尚未实现（阶段 1 只有协议骨架）`)
}
