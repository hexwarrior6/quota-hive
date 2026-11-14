// 阶段 3：TTL 缓存 + single-flight（docs/PLAN.md §4.4）。
// - TTL 缓存：Map<auth_index, { snapshot, expiresAt }>，TTL 5 分钟（T3 自动检查间隔 ≥5 分钟）
// - single-flight：同一账号的并发查询合并为一个在途 Promise（T3 以 concurrency 4 并发读账号）
// - 负缓存：成功与失败快照同样缓存 —— collector 失败（含上游 401/403）在 TTL 内不重试，
//   满足 PLAN"不做重试风暴"；本层没有任何重试逻辑。
// - collector 抛出的异常统一转成 error 快照（status: 'error'）→ 协议层据此返回 502，
//   单账号失败不影响其他账号。
import type { AccountConfig, QuotaSnapshot } from './types.js'

export const CACHE_TTL_MS = 5 * 60 * 1000

export interface QuotaCache {
  get(account: AccountConfig): Promise<QuotaSnapshot>
}

export function createQuotaCache(
  fetchFresh: (account: AccountConfig) => Promise<QuotaSnapshot>,
  options: {
    ttlMs?: number
    /** 注入时钟，测试用 */
    now?: () => number
    /** 缓存命中回调（dev 终端观测命中/采集时间用） */
    onHit?: (key: string, ageMs: number) => void
  } = {},
): QuotaCache {
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS
  const now = options.now ?? (() => Date.now())
  const store = new Map<string, { snapshot: QuotaSnapshot; expiresAt: number; storedAt: number }>()
  const inflight = new Map<string, Promise<QuotaSnapshot>>()

  function asErrorSnapshot(account: AccountConfig, err: unknown): QuotaSnapshot {
    return {
      id: account.id,
      label: account.label,
      platform: account.collector,
      status: 'error',
      message: err instanceof Error ? err.message : String(err),
      checkedAt: new Date(now()).toISOString(),
      windows: [],
    }
  }

  return {
    async get(account: AccountConfig): Promise<QuotaSnapshot> {
      const key = account.id
      const hit = store.get(key)
      if (hit && hit.expiresAt > now()) {
        options.onHit?.(key, now() - hit.storedAt)
        return hit.snapshot
      }
      store.delete(key) // 过期即弃

      // single-flight：首个调用者发起上游请求，后续并发调用者共用同一 Promise
      let pending = inflight.get(key)
      if (!pending) {
        pending = fetchFresh(account).then(
          (snapshot) => snapshot,
          (err) => asErrorSnapshot(account, err),
        )
        inflight.set(key, pending)
        void pending.then(() => inflight.delete(key))
      }

      const snapshot = await pending
      // 成功与失败快照都写入缓存（负缓存）：TTL 内不重试上游
      store.set(key, { snapshot, expiresAt: now() + ttlMs, storedAt: now() })
      return snapshot
    },
  }
}
