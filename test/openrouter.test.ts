import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectOpenRouter, parseOpenRouterKeyResponse } from '../plugins/openrouter/index.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-12-08T03:20:00.000Z'
const NOW = new Date(CHECKED_AT)

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 'or-main',
  label: 'OpenRouter · 主账号',
  collector: 'openrouter',
  ...over,
})

describe('parseOpenRouterKeyResponse', () => {
  it('free_model_daily_requests → period 窗口（UTC 零点重置）+ 美元余额', () => {
    const snap = parseOpenRouterKeyResponse(
      {
        data: {
          limit: 50,
          limit_remaining: 8.42,
          free_model_daily_requests: { used: 412, limit: 1000, remaining: 588 },
        },
      },
      { checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.platform, 'openrouter')
    assert.equal(snap.windows.length, 1)
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.label, '免费模型每日请求')
    assert.ok(Math.abs((snap.windows[0]?.usedPercent ?? 0) - 41.2) < 1e-9)
    assert.equal(snap.windows[0]?.resetsAt, '2026-12-09T00:00:00.000Z')
    assert.equal(snap.windows[0]?.periodMs, 86_400_000)
    assert.deepEqual(snap.balance, { value: 8.42, currency: 'USD' })
  })

  it('used 超过 limit → 已用百分比封顶 100', () => {
    const snap = parseOpenRouterKeyResponse(
      { data: { free_model_daily_requests: { used: 1004, limit: 1000, remaining: -4 } } },
      { checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.windows[0]?.usedPercent, 100)
  })

  it('limit_remaining 为 null（Key 不限额）→ 不产出 balance', () => {
    const snap = parseOpenRouterKeyResponse(
      {
        data: {
          limit_remaining: null,
          free_model_daily_requests: { used: 17, limit: 50, remaining: 33 },
        },
      },
      { checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.windows[0]?.usedPercent, 34)
    assert.equal(snap.balance, undefined)
  })

  it('limit=0 / limit_remaining=0（纯免费模型 Key）→ 不展示 0 USD 余额', () => {
    const snap = parseOpenRouterKeyResponse(
      {
        data: {
          limit: 0,
          limit_remaining: 0,
          free_model_daily_requests: { used: 8, limit: 1000, remaining: 992 },
        },
      },
      { checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.windows[0]?.usedPercent, 0.8)
    assert.equal(snap.balance, undefined)
  })

  it('缺少 free_model_daily_requests → 明确报错', () => {
    assert.throws(
      () => parseOpenRouterKeyResponse({ data: { usage: 1 } }, { checkedAt: CHECKED_AT, now: NOW }),
      /free_model_daily_requests/,
    )
  })
})

describe('collectOpenRouter', () => {
  it('fixture 模式解析 fixtures/openrouter.json', async () => {
    const fixtureAbs = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../fixtures/openrouter.json',
    )
    const snap = await collectOpenRouter(account({ fixture: fixtureAbs }))
    assert.equal(snap.status, 'ok')
    assert.equal(snap.platformName, 'OpenRouter')
    assert.equal(snap.monogram, 'OR')
    assert.ok(Math.abs((snap.windows[0]?.usedPercent ?? 0) - 41.2) < 1e-9)
    assert.deepEqual(snap.balance, { value: 8.42, currency: 'USD' })
  })

  it('缺凭据 → error 快照并提示环境变量名', async () => {
    const saved = process.env['OPENROUTER_API_KEY']
    delete process.env['OPENROUTER_API_KEY']
    try {
      const snap = await collectOpenRouter(account({ credentialEnv: 'OPENROUTER_API_KEY' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /OPENROUTER_API_KEY/)
    } finally {
      if (saved !== undefined) process.env['OPENROUTER_API_KEY'] = saved
    }
  })

  it('mock fetch：带 Bearer Key 请求 /api/v1/key', async () => {
    const saved = process.env['OPENROUTER_API_KEY']
    process.env['OPENROUTER_API_KEY'] = 'sk-or-v1-test'
    try {
      const calls: string[] = []
      const fakeFetch: typeof fetch = async (url, init) => {
        calls.push(String(url))
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('authorization'), 'Bearer sk-or-v1-test')
        return Response.json({
          data: {
            limit: null,
            limit_remaining: null,
            free_model_daily_requests: { used: 17, limit: 50, remaining: 33 },
          },
        })
      }

      const snap = await collectOpenRouter(
        account({ credentialEnv: 'OPENROUTER_API_KEY' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.usedPercent, 34)
      assert.equal(snap.balance, undefined)
      assert.deepEqual(calls, ['https://openrouter.ai/api/v1/key'])
    } finally {
      if (saved !== undefined) process.env['OPENROUTER_API_KEY'] = saved
      else delete process.env['OPENROUTER_API_KEY']
    }
  })

  it('HTTP 401 → Key 失效提示', async () => {
    const saved = process.env['OPENROUTER_API_KEY']
    process.env['OPENROUTER_API_KEY'] = 'revoked_key'
    try {
      const fakeFetch = (async () => new Response('{}', { status: 401 })) as unknown as typeof fetch
      const snap = await collectOpenRouter(
        account({ credentialEnv: 'OPENROUTER_API_KEY' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /HTTP 401/)
      assert.match(snap.message ?? '', /API Key/)
    } finally {
      if (saved !== undefined) process.env['OPENROUTER_API_KEY'] = saved
      else delete process.env['OPENROUTER_API_KEY']
    }
  })
})
