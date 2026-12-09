import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CACHE_TTL_MS, createQuotaCache } from '../src/cache.js'
import { createApp } from '../src/server.js'
import { fixture } from './helpers.js'
import type { AccountConfig, QuotaSnapshot } from '../src/types.js'

const acc = (id: string): AccountConfig => ({
  id,
  label: id,
  collector: 'manual',
})

const okSnap = (id: string): QuotaSnapshot => ({
  id,
  label: id,
  platform: 'test',
  status: 'ok',
  checkedAt: '2026-11-14T08:00:00.000Z',
  windows: [{ kind: 'monthly', usedPercent: 42.5, resetsAt: '2026-12-01T00:00:00.000Z' }],
})

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms))

describe('quota cache：TTL', () => {
  it('TTL 内命中缓存，不重复调上游；过期后重新调', async () => {
    let calls = 0
    let clock = 0
    const cache = createQuotaCache(async () => {
      calls++
      return okSnap('a')
    }, { now: () => clock })

    await cache.get(acc('a'))
    await cache.get(acc('a'))
    assert.equal(calls, 1, 'TTL 内第二次 get 不应打上游')

    clock = CACHE_TTL_MS + 1 // 越过过期线
    await cache.get(acc('a'))
    assert.equal(calls, 2, '过期后应重新调上游')
  })

  it('refresh 跳过 TTL 缓存', async () => {
    let calls = 0
    const cache = createQuotaCache(async () => {
      calls++
      return okSnap('a')
    })
    await cache.get(acc('a'))
    await cache.get(acc('a'), { refresh: true })
    assert.equal(calls, 2, 'refresh 应强制重新采集')
  })

  it('不同账号互不影响，各自缓存', async () => {
    const seen: string[] = []
    const cache = createQuotaCache(async (a) => {
      seen.push(a.id)
      return okSnap(a.id)
    })
    await cache.get(acc('a'))
    await cache.get(acc('b'))
    await cache.get(acc('a'))
    assert.deepEqual(seen, ['a', 'b'])
  })
})

describe('quota cache：single-flight（并发请求合并）', () => {
  it('同一账号并发查询只打一次上游，结果一致', async () => {
    let calls = 0
    const cache = createQuotaCache(async (a) => {
      calls++
      await sleep(15) // 制造并发窗口
      return okSnap(a.id)
    })
    const [x, y, z] = await Promise.all([cache.get(acc('a')), cache.get(acc('a')), cache.get(acc('a'))])
    assert.equal(calls, 1)
    assert.deepEqual(x, y)
    assert.deepEqual(y, z)
  })

  it('并发查询不同账号，各打一次上游', async () => {
    let calls = 0
    const cache = createQuotaCache(async (a) => {
      calls++
      await sleep(10)
      return okSnap(a.id)
    })
    await Promise.all([cache.get(acc('a')), cache.get(acc('b')), cache.get(acc('c'))])
    assert.equal(calls, 3)
  })

  it('clear 后同账号重新采集，晚到的旧结果不会回填', async () => {
    let finishOld!: (value: QuotaSnapshot) => void
    const old = new Promise<QuotaSnapshot>((resolve) => { finishOld = resolve })
    const cache = createQuotaCache((account) =>
      account.label === 'old' ? old : Promise.resolve(okSnap('new')),
    )
    const previousRequest = cache.get({ ...acc('a'), label: 'old' })
    cache.clear()
    assert.equal((await cache.get(acc('a'))).id, 'new')
    finishOld(okSnap('old'))
    assert.equal((await previousRequest).id, 'old')
    assert.equal((await cache.get(acc('a'))).id, 'new')
  })
})

describe('quota cache：失败降级与负缓存', () => {
  it('error 快照同样负缓存：TTL 内不重试上游', async () => {
    let calls = 0
    const cache = createQuotaCache(async () => {
      calls++
      return { ...okSnap('a'), status: 'error', message: '上游 401：凭据失效', windows: [] }
    })
    const first = await cache.get(acc('a'))
    const second = await cache.get(acc('a'))
    assert.equal(calls, 1, '失败快照在 TTL 内不应重试上游')
    assert.equal(first.status, 'error')
    assert.equal(second.status, 'error')
  })

  it('collector 抛异常 → 转 error 快照并负缓存', async () => {
    let calls = 0
    const cache = createQuotaCache(async () => {
      calls++
      throw new Error('上游 401：凭据失效')
    })
    const snap = await cache.get(acc('a'))
    assert.equal(snap.status, 'error')
    assert.match(snap.message ?? '', /401/)
    await cache.get(acc('a'))
    assert.equal(calls, 1, '转换后的 error 快照也应负缓存')
  })
})

// 缓存接入 /api/quotas 后的端点契约回归
describe('缓存接入 /api/quotas 链路', () => {
  const accounts: AccountConfig[] = [
    { id: 'xai-demo', label: 'xai-demo', collector: 'manual' },
    { id: 'xai-broken', label: 'xai-broken', collector: 'manual' },
  ]

  function makeCachedApp(upstreamCalls: { count: number }) {
    const cache = createQuotaCache(async (a) => {
      upstreamCalls.count++
      if (a.id === 'xai-broken') throw new Error('上游 401：凭据失效')
      return fixture('snapshot-monthly.json')
    })
    return createApp({
      accounts,
      resolveSnapshot: (a, options) => cache.get(a, options),
    })
  }

  it('成功账号与失败账号同屏返回，HTTP 200', async () => {
    const app = makeCachedApp({ count: 0 })
    const res = await app.request('/api/quotas')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { quotas: QuotaSnapshot[] }
    const byId = new Map(body.quotas.map((q) => [q.id, q]))
    assert.equal(byId.get('xai-demo')?.status, 'ok')
    assert.equal(byId.get('xai-broken')?.status, 'error')
    assert.match(byId.get('xai-broken')?.message ?? '', /401/)
  })

  it('并发 4 路请求 → 每个账号只调一次上游，快照一致', async () => {
    const upstream = { count: 0 }
    const app = makeCachedApp(upstream)
    const results = await Promise.all(
      [1, 2, 3, 4].map(async () => {
        const res = await app.request('/api/quotas')
        return (await res.json()) as { quotas: QuotaSnapshot[] }
      }),
    )
    assert.equal(upstream.count, 2, '两个账号各一次上游调用（single-flight）')
    for (const r of results) assert.deepEqual(r.quotas, results[0]!.quotas)
  })

  it('TTL 内重复请求不重打上游（失败账号负缓存）', async () => {
    const upstream = { count: 0 }
    const app = makeCachedApp(upstream)
    await app.request('/api/quotas')
    await app.request('/api/quotas')
    assert.equal(upstream.count, 2, '两个账号各一次，TTL 内不重试')
  })

  it('?refresh=1 强制重新采集', async () => {
    const upstream = { count: 0 }
    const app = makeCachedApp(upstream)
    await app.request('/api/quotas')
    await app.request('/api/quotas?refresh=1')
    assert.equal(upstream.count, 4, '两个账号各刷新一次')
  })

  it('一个上游超时只影响该账号，即使采集器未响应取消', async () => {
    let signal: AbortSignal | undefined
    const stuck = new Promise<QuotaSnapshot>(() => {})
    const cache = createQuotaCache((account, requestSignal) => {
      if (account.id !== 'xai-broken') return Promise.resolve(okSnap(account.id))
      signal = requestSignal
      return stuck
    }, { timeoutMs: 10 })
    const app = createApp({ accounts, resolveSnapshot: (account) => cache.get(account) })
    const res = await app.request('/api/quotas')
    assert.equal(res.status, 200)
    const { quotas } = await res.json() as { quotas: QuotaSnapshot[] }
    assert.equal(quotas[0]?.status, 'ok')
    assert.equal(quotas[1]?.status, 'error')
    assert.match(quotas[1]?.message ?? '', /超时/)
    assert.equal(signal?.aborted, true)
  })
})
