import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectTokenHarbor, parseTokenHarborResponse } from '../plugins/tokenharbor/index.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-12-05T08:30:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 'th-main',
  label: 'Token Harbor · 主账号',
  collector: 'tokenharbor',
  ...over,
})

describe('parseTokenHarborResponse', () => {
  it('解析 Agent Pass weekly + free period 窗口与 USD 余额', () => {
    const snap = parseTokenHarborResponse(
      {
        ok: true,
        on_plan: true,
        plan_used_pct: 53,
        used_pct: 12,
        reset_at: '2026-12-10T12:44:00.966+00:00',
      },
      {
        wallet: {
          balance_paid: 4.5,
          balance_trial: 0.5,
          balance_bonus: 1.25,
          balance_bonus_locked: 10,
        },
      },
      { checkedAt: CHECKED_AT },
    )

    assert.equal(snap.status, 'ok')
    assert.equal(snap.platform, 'tokenharbor')
    assert.equal(snap.windows.length, 2)
    assert.deepEqual(snap.windows[0], {
      kind: 'weekly',
      label: '订阅周额度',
      usedPercent: 53,
      resetsAt: '2026-12-10T12:44:00.966Z',
    })
    assert.deepEqual(snap.windows[1], {
      kind: 'period',
      label: '免费模型额度',
      usedPercent: 12,
      resetsAt: '2026-12-10T12:44:00.966Z',
    })
    assert.deepEqual(snap.balance, { value: 6.25, currency: 'USD' })
  })

  it('includeFreeAllowance: false 时只保留 Agent Pass weekly 窗口', () => {
    const snap = parseTokenHarborResponse(
      {
        ok: true,
        on_plan: true,
        plan_used_pct: 53,
        used_pct: 0,
        reset_at: '2026-12-10T12:44:00.966+00:00',
      },
      undefined,
      { checkedAt: CHECKED_AT, includeFreeAllowance: false },
    )
    assert.equal(snap.windows.length, 1)
    assert.equal(snap.windows[0]?.kind, 'weekly')
    assert.equal(snap.balance, undefined)
  })
})

describe('collectTokenHarbor', () => {
  it('fixture 模式解析 fixtures/tokenharbor.json', async () => {
    const fixtureAbs = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../fixtures/tokenharbor.json',
    )
    const snap = await collectTokenHarbor(account({ fixture: fixtureAbs }))
    assert.equal(snap.status, 'ok')
    assert.equal(snap.platformName, 'Token Harbor')
    assert.equal(snap.monogram, 'TH')
    assert.equal(snap.windows[0]?.kind, 'weekly')
    assert.equal(snap.windows[0]?.usedPercent, 53)
    assert.deepEqual(snap.balance, { value: 0, currency: 'USD' })
  })

  it('缺凭据 → 返回 error 快照并提示环境变量名', async () => {
    const saved = process.env['TOKENHARBOR_COOKIE']
    delete process.env['TOKENHARBOR_COOKIE']
    try {
      const snap = await collectTokenHarbor(account({ credentialEnv: 'TOKENHARBOR_COOKIE' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /TOKENHARBOR_COOKIE/)
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_COOKIE'] = saved
    }
  })

  it('真实模式：Cookie 鉴权并行拉取两个接口（mock fetch）', async () => {
    const saved = process.env['TOKENHARBOR_COOKIE']
    process.env['TOKENHARBOR_COOKIE'] = 'th_session=abc123'
    try {
      const calls: Array<{ url: string; headers: Record<string, string> }> = []
      const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>
        calls.push({ url: String(url), headers })
        if (String(url).includes('/api/me/free-tier')) {
          return new Response(
            JSON.stringify({
              ok: true,
              on_plan: true,
              plan_used_pct: 53,
              used_pct: 0,
              reset_at: '2026-12-10T12:44:00.966+00:00',
            }),
            { status: 200 },
          )
        }
        return new Response(
          JSON.stringify({
            wallet: { balance_paid: 1.5, balance_trial: 0, balance_bonus: 0, balance_bonus_locked: 0 },
          }),
          { status: 200 },
        )
      }) as unknown as typeof fetch

      const snap = await collectTokenHarbor(
        account({ credentialEnv: 'TOKENHARBOR_COOKIE' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.usedPercent, 53)
      assert.deepEqual(snap.balance, { value: 1.5, currency: 'USD' })
      assert.equal(calls.length, 2)
      assert.equal(calls[0]!.headers['cookie'], 'th_session=abc123')
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_COOKIE'] = saved
      else delete process.env['TOKENHARBOR_COOKIE']
    }
  })

  it('HTTP 401 → 返回 Cookie 失效提示', async () => {
    const saved = process.env['TOKENHARBOR_COOKIE']
    process.env['TOKENHARBOR_COOKIE'] = 'expired_cookie'
    try {
      const fakeFetch = (async () =>
        new Response(JSON.stringify({ error: { message: 'Please sign in.' } }), {
          status: 401,
        })) as unknown as typeof fetch
      const snap = await collectTokenHarbor(
        account({ credentialEnv: 'TOKENHARBOR_COOKIE' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /HTTP 401/)
      assert.match(snap.message ?? '', /Cookie/)
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_COOKIE'] = saved
      else delete process.env['TOKENHARBOR_COOKIE']
    }
  })
})
