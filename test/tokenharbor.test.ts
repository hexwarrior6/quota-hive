import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectTokenHarbor, parseTokenHarborResponse } from '../plugins/tokenharbor/index.js'
import { pacePercent } from '../public/pace.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-12-05T08:30:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 'th-main',
  label: 'Token Harbor · 主账号',
  collector: 'tokenharbor',
  ...over,
})

describe('parseTokenHarborResponse', () => {
  it('解析 Agent Pass weekly + free period 窗口', () => {
    const snap = parseTokenHarborResponse(
      {
        on_plan: true,
        plan_used_pct: 53,
        used_pct: 12,
        period_started_at: '2026-12-03T12:44:00.966+00:00',
        reset_at: '2026-12-10T12:44:00.966+00:00',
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
      periodMs: 7 * 86_400_000,
    })
    assert.deepEqual(snap.windows[1], {
      kind: 'period',
      label: '免费模型额度',
      usedPercent: 12,
      resetsAt: '2026-12-10T12:44:00.966Z',
      periodMs: 7 * 86_400_000,
    })
    const midpoint = Date.parse('2026-12-07T00:44:00.966Z')
    assert.equal(pacePercent(snap.windows[0], midpoint), 50)
    assert.equal(pacePercent(snap.windows[1], midpoint), 50)
    assert.equal(snap.balance, undefined)
  })

  it('只有免费额度时也使用上游返回的窗口，兼容只返回 period_ends_at', () => {
    const snap = parseTokenHarborResponse(
      {
        on_plan: false,
        used_pct: 0,
        activated: true,
        period_ends_at: '2026-12-10T12:44:00.966Z',
      },
      { checkedAt: CHECKED_AT },
    )
    assert.equal(snap.windows.length, 1)
    assert.equal(pacePercent(snap.windows[0], Date.parse('2026-12-07T00:44:00.966Z')), 50)
  })

  it('includeFreeAllowance: false 时只保留 Agent Pass weekly 窗口', () => {
    const snap = parseTokenHarborResponse(
      {
        on_plan: true,
        plan_used_pct: 53,
        used_pct: 0,
        reset_at: '2026-12-10T12:44:00.966+00:00',
      },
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
    assert.equal(snap.balance, undefined)
  })

  it('缺凭据 → 返回 error 快照并提示环境变量名', async () => {
    const saved = process.env['TOKENHARBOR_API_KEY']
    delete process.env['TOKENHARBOR_API_KEY']
    try {
      const snap = await collectTokenHarbor(account({ credentialEnv: 'TOKENHARBOR_API_KEY' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /TOKENHARBOR_API_KEY/)
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_API_KEY'] = saved
    }
  })

  it('使用 API Key 仅调用官方额度接口（mock fetch）', async () => {
    const saved = process.env['TOKENHARBOR_API_KEY']
    process.env['TOKENHARBOR_API_KEY'] = 'thk_live_test'
    try {
      const calls: string[] = []
      const fakeFetch: typeof fetch = async (url, init) => {
        calls.push(String(url))
        const headers = new Headers(init?.headers)
        assert.equal(headers.get('authorization'), 'Bearer thk_live_test')
        assert.equal(headers.has('cookie'), false)
        return Response.json({
          on_plan: false,
          plan_used_pct: 0,
          used_pct: 0,
          activated: false,
          period_ends_at: null,
          reset_at: null,
        })
      }

      const snap = await collectTokenHarbor(
        account({ credentialEnv: 'TOKENHARBOR_API_KEY' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'ok')
      assert.deepEqual(snap.windows, [{ kind: 'period', label: '免费模型额度', usedPercent: 0 }])
      assert.equal(pacePercent(snap.windows[0], Date.parse(CHECKED_AT)), null)
      assert.equal(snap.balance, undefined)
      assert.deepEqual(calls, ['https://tokenharbor.ai/api/cli/free-tier'])
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_API_KEY'] = saved
      else delete process.env['TOKENHARBOR_API_KEY']
    }
  })

  it('HTTP 401 → 返回 API Key 失效提示', async () => {
    const saved = process.env['TOKENHARBOR_API_KEY']
    process.env['TOKENHARBOR_API_KEY'] = 'revoked_key'
    try {
      const fakeFetch = (async () =>
        new Response(JSON.stringify({ error: { message: 'Please sign in.' } }), {
          status: 401,
        })) as unknown as typeof fetch
      const snap = await collectTokenHarbor(
        account({ credentialEnv: 'TOKENHARBOR_API_KEY' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /HTTP 401/)
      assert.match(snap.message ?? '', /API Key/)
    } finally {
      if (saved !== undefined) process.env['TOKENHARBOR_API_KEY'] = saved
      else delete process.env['TOKENHARBOR_API_KEY']
    }
  })
})
