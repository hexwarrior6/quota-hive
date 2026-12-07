import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { collectQiniu, parseQiniuQuota } from '../plugins/qiniu/index.js'
import { loadAccounts } from '../src/config.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-12-07T01:17:38.000Z'
const NOW = new Date(CHECKED_AT)
const AK = 'ak-test-123'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  collector: 'qiniu',
  ...over,
})

const quotaResp = (over: Partial<Record<string, unknown>> = {}) => ({
  status: true,
  data: { verified: true, limit: 100_000_000, used: 8_058_816, remaining: 91_941_184, reset_at: '2026-12-08T00:00:00+08:00', ...over },
})

// 真实模式需要 AK/SK 两个环境变量；用完恢复，避免污染其他用例
async function withCreds(fn: () => Promise<void>, accessKey = AK, secretKey = 'sk-test') {
  const saved = { AK: process.env['QINIU_ACCESS_KEY'], SK: process.env['QINIU_SECRET_KEY'] }
  process.env['QINIU_ACCESS_KEY'] = accessKey
  process.env['QINIU_SECRET_KEY'] = secretKey
  try {
    await fn()
  } finally {
    for (const [k, v] of Object.entries(saved) as Array<[string, string | undefined]>) {
      const envKey = k === 'AK' ? 'QINIU_ACCESS_KEY' : 'QINIU_SECRET_KEY'
      if (v !== undefined) process.env[envKey] = v
      else delete process.env[envKey]
    }
  }
}

describe('parseQiniuQuota（控制台免费额度接口）', () => {
  it('used/limit → 已用百分比（8.0588M / 1 亿 ≈ 8.06%）', () => {
    const snap = parseQiniuQuota(quotaResp(), { checkedAt: CHECKED_AT, now: NOW })
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.usedPercent.toFixed(2), '8.06')
    assert.equal(snap.windows[0]?.periodMs, 86_400_000)
  })

  it('reset_at 来自接口（明日零点）', () => {
    const snap = parseQiniuQuota(quotaResp(), { checkedAt: CHECKED_AT, now: NOW })
    const resetsAt = snap.windows[0]?.resetsAt
    assert.ok(resetsAt)
    assert.equal(new Date(resetsAt!).getHours(), 0)
    assert.equal(new Date(resetsAt!).getDate(), 8)
  })

  it('接口 limit 缺失/为 0 → 回退 dailyTokenLimit', () => {
    const snap = parseQiniuQuota(quotaResp({ limit: 0 }), {
      checkedAt: CHECKED_AT,
      now: NOW,
      fallbackLimit: 100_000_000,
    })
    assert.equal(snap.windows[0]?.usedPercent.toFixed(2), '8.06')
  })

  it('未认证 verified=false → 报错', () => {
    assert.throws(() => parseQiniuQuota(quotaResp({ verified: false }), { checkedAt: CHECKED_AT, now: NOW }))
  })

  it('status=false → 报错', () => {
    assert.throws(() => parseQiniuQuota({ status: false }, { checkedAt: CHECKED_AT, now: NOW }))
  })

  it('缺少 limit/used → 报错', () => {
    assert.throws(() => parseQiniuQuota({ status: true, data: { verified: true } }, { checkedAt: CHECKED_AT, now: NOW }))
  })
})

describe('collectQiniu', () => {
  it('fixture 替身：解析 fixtures/qiniu-responses.json，不发对外请求', async () => {
    const fixtureAbs = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/qiniu-responses.json')
    const snap = await collect(
      account({ fixture: fixtureAbs, credentialEnv: 'QINIU_SECRET_KEY' }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.usedPercent.toFixed(2), '8.06')
    assert.ok(snap.windows[0]?.resetsAt)
  })

  it('真实模式缺 SK → error 快照并指明环境变量名', async () => {
    const savedAK = process.env['QINIU_ACCESS_KEY']
    const savedSK = process.env['QINIU_SECRET_KEY']
    process.env['QINIU_ACCESS_KEY'] = AK
    delete process.env['QINIU_SECRET_KEY']
    try {
      const snap = await collectQiniu(account({ credentialEnv: 'QINIU_SECRET_KEY' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /QINIU_SECRET_KEY/)
    } finally {
      if (savedAK !== undefined) process.env['QINIU_ACCESS_KEY'] = savedAK
      else delete process.env['QINIU_ACCESS_KEY']
      if (savedSK !== undefined) process.env['QINIU_SECRET_KEY'] = savedSK
      else delete process.env['QINIU_SECRET_KEY']
    }
  })

  it('真实模式缺 AK → error 快照并指明 QINIU_ACCESS_KEY', async () => {
    const saved = process.env['QINIU_ACCESS_KEY']
    delete process.env['QINIU_ACCESS_KEY']
    try {
      const snap = await collectQiniu(account({ credentialEnv: 'QINIU_SECRET_KEY' }), async () => {
        throw new Error('不应发起请求')
      })
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /QINIU_ACCESS_KEY/)
    } finally {
      if (saved !== undefined) process.env['QINIU_ACCESS_KEY'] = saved
    }
  })

  it('真实模式：AK/SK 签名请求 → 响应正确解析（mock fetch，无真实外呼）', async () => {
    await withCreds(async () => {
      const calls: Array<{ url: string; authorization: string }> = []
      const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
        calls.push({
          url: String(url),
          authorization: String((init?.headers as Record<string, string>)['authorization']),
        })
        return new Response(JSON.stringify(quotaResp()), { status: 200 })
      }) as unknown as typeof fetch

      const snap = await collectQiniu(
        account({ credentialEnv: 'QINIU_SECRET_KEY', params: { campaign: '1024-free' } }),
        fakeFetch,
      )
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.usedPercent.toFixed(2), '8.06')
      assert.equal(calls.length, 1)
      assert.match(calls[0]!.url, /free-model-campaigns\/1024-free\/quota/)
      // Authorization 是 Qiniu AK:签名 格式（HMAC-SHA1 + URL-safe Base64，带 base64 padding '='）
      assert.match(calls[0]!.authorization, new RegExp(`^Qiniu ${AK}:[A-Za-z0-9_-]+=*$`))
    })
  })

  it('HTTP 401 → 返回 AK/SK 鉴权提示', async () => {
    await withCreds(async () => {
      const fakeFetch = (async () =>
        new Response('unauthorized', { status: 401 })) as unknown as typeof fetch
      const snap = await collectQiniu(
        account({ credentialEnv: 'QINIU_SECRET_KEY' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /QINIU_SECRET_KEY/)
      assert.match(snap.message ?? '', /401/)
    }, AK, 'sk-wrong')
  })
})

describe('config.yaml 集成：qiniu 账号', () => {
  const accounts = loadAccounts()
  it('qiniu-main 的 collector=qiniu，凭据指向 QINIU_SECRET_KEY，AK 已从 params 移除（改走 env）', () => {
    const q = accounts.find((a) => a.id === 'qiniu-main')!
    assert.equal(q.collector, 'qiniu')
    assert.equal(q.credentialEnv, 'QINIU_SECRET_KEY')
    assert.equal(q.params?.['accessKey'], undefined) // AK 不再入 config.yaml
  })
  it('全链路（合成 fixture 账号）：collect → period 窗口', async () => {
    const fixtureAbs = path.join(path.dirname(fileURLToPath(import.meta.url)), '../fixtures/qiniu-responses.json')
    const snap = await collect(
      account({ fixture: fixtureAbs, credentialEnv: 'QINIU_SECRET_KEY' }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.usedPercent.toFixed(2), '8.06')
  })
})
