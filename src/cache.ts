// TTL 缓存 + single-flight。
// - TTL 缓存：Map<account.id, { snapshot, expiresAt }>，默认 5 分钟
// - single-flight：同一账号的并发查询合并为一个在途 Promise
// - 负缓存：成功与失败快照同样缓存 —— collector 失败（含上游 401/403）在 TTL 内不重试，
//   本层没有任何重试逻辑。
// - collector 抛出的异常统一转成 error 快照；HTTP 层照常返回，单账号失败不影响其他账号。
import { errorSnapshot } from './snapshot.js'
import type { AccountConfig, QuotaSnapshot } from './types.js'

export const CACHE_TTL_MS = 5 * 60 * 1000
const COLLECTION_TIMEOUT_MS = 15_000

export interface QuotaCache {
  /** refresh: true 时跳过 TTL 缓存，强制重新采集（仍与在途请求合并）。 */
  get(account: AccountConfig, options?: { refresh?: boolean }): Promise<QuotaSnapshot>
  /** 清空全部缓存（用于服务端热重载插件或 config.yaml 后）。 */
  clear(): void
}

export function createQuotaCache(
  fetchFresh: (account: AccountConfig, signal: AbortSignal) => Promise<QuotaSnapshot>,
  options: {
    ttlMs?: number
    timeoutMs?: number
    /** 注入时钟，测试用 */
    now?: () => number
    /** 缓存命中回调（dev 终端观测命中/采集时间用） */
    onHit?: (key: string, ageMs: number) => void
  } = {},
): QuotaCache {
  const ttlMs = options.ttlMs ?? CACHE_TTL_MS
  const timeoutMs = options.timeoutMs ?? COLLECTION_TIMEOUT_MS
  const now = options.now ?? (() => Date.now())
  const store = new Map<string, { snapshot: QuotaSnapshot; expiresAt: number; storedAt: number }>()
  const inflight = new Map<string, Promise<QuotaSnapshot>>()

  async function collect(account: AccountConfig): Promise<QuotaSnapshot> {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout> | undefined
    const deadline = new Promise<never>((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('上游额度采集超时')
        reject(error)
        controller.abort(error)
      }, timeoutMs)
    })
    try {
      return await Promise.race([
        fetchFresh(account, controller.signal),
        deadline,
      ])
    } catch (err) {
      return errorSnapshot(account, err, new Date(now()).toISOString())
    } finally {
      clearTimeout(timer)
    }
  }

  return {
    async get(
      account: AccountConfig,
      getOptions: { refresh?: boolean } = {},
    ): Promise<QuotaSnapshot> {
      const key = account.id
      if (getOptions.refresh) store.delete(key) // 手动刷新：丢弃旧值，走下面的重新采集

      const hit = store.get(key)
      if (hit && hit.expiresAt > now()) {
        options.onHit?.(key, now() - hit.storedAt)
        return hit.snapshot
      }
      store.delete(key) // 过期即弃

      // single-flight：首个调用者发起上游请求，后续并发调用者共用同一 Promise
      const inflightRequest = inflight.get(key)
      if (inflightRequest) return inflightRequest

      const pending = collect(account).then((snapshot) => {
        // 清缓存后，上一版请求仍可完成，但不会写入新缓存或删除新请求。
        if (inflight.get(key) === pending) {
          inflight.delete(key)
          const storedAt = now()
          store.set(key, { snapshot, expiresAt: storedAt + ttlMs, storedAt })
        }
        return snapshot
      })
      inflight.set(key, pending)
      return pending
    },
    clear(): void {
      store.clear()
      inflight.clear()
    },
  }
}
