import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { CACHE_TTL_MS, createQuotaCache } from '../src/cache.js'
import { createApp } from '../src/server.js'
import { apiCall, fixture, XAI_URL } from './helpers.js'
import type { AccountConfig, QuotaSnapshot } from '../src/types.js'

const acc = (id: string): AccountConfig => ({
  id,
  label: id,
  provider: 'xai',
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

describe('quota cache：single-flight（T3 concurrency 4 并发合并）', () => {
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

// 缓存进 api-call 链路后的端点契约回归（阶段 3 门禁）
describe('阶段 3 集成：缓存接入 api-call 链路', () => {
  const accounts: AccountConfig[] = [
    { id: 'xai-demo', label: 'xai-demo', provider: 'xai', collector: 'manual' },
    { id: 'xai-broken', label: 'xai-broken', provider: 'xai', collector: 'manual' },
  ]

  function makeCachedApp(upstreamCalls: { count: number }) {
    const cache = createQuotaCache(async (a) => {
      upstreamCalls.count++
      if (a.id === 'xai-broken') throw new Error('上游 401：凭据失效')
      return fixture('snapshot-monthly.json')
    })
    return createApp({
      managementKey: 'test-key',
      accounts,
      resolveSnapshot: (a) => cache.get(a),
    })
  }

  it('成功路径：HTTP 200 + status_code 200 + body 是 JSON 字符串（经缓存路径）', async () => {
    const app = makeCachedApp({ count: 0 })
    const res = await apiCall(app, {
      auth_index: 'xai-demo',
      method: 'GET',
      url: XAI_URL,
      header: { Authorization: 'Bearer $TOKEN$' },
    })
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number; body: unknown }
    assert.equal(payload.status_code, 200)
    assert.equal(typeof payload.body, 'string')
    const parsed = JSON.parse(payload.body as string) as { config: { creditUsagePercent: number } }
    assert.equal(parsed.config.creditUsagePercent, 42.5)
  })

  it('非 2xx 降级：坏账号 status_code 502，好账号不受影响', async () => {
    const app = makeCachedApp({ count: 0 })
    const bad = await apiCall(app, { auth_index: 'xai-broken', url: XAI_URL })
    const badPayload = (await bad.json()) as { status_code: number; body: string }
    assert.equal(bad.status, 200)
    assert.equal(badPayload.status_code, 502)
    assert.match(badPayload.body, /401/)

    const good = await apiCall(app, { auth_index: 'xai-demo', url: XAI_URL })
    const goodPayload = (await good.json()) as { status_code: number }
    assert.equal(goodPayload.status_code, 200)
  })

  it('T3 并发 4 路探测同一账号 → 上游只调一次，响应一致', async () => {
    const upstream = { count: 0 }
    const app = makeCachedApp(upstream)
    const results = await Promise.all(
      [1, 2, 3, 4].map(() =>
        apiCall(app, { auth_index: 'xai-demo', url: XAI_URL }).then((r) => r.json()),
      ),
    )
    assert.equal(upstream.count, 1, '并发 4 路应被 single-flight 合并为一次上游调用')
    for (const r of results) {
      assert.deepEqual(r, results[0])
    }
  })

  it('TTL 内重复探测不重打上游（负缓存兜住失败账号）', async () => {
    const upstream = { count: 0 }
    const app = makeCachedApp(upstream)
    await apiCall(app, { auth_index: 'xai-broken', url: XAI_URL })
    await apiCall(app, { auth_index: 'xai-broken', url: XAI_URL })
    assert.equal(upstream.count, 1, '失败快照在 TTL 内不应重试上游')
  })
})
