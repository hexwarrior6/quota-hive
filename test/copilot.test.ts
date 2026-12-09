import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectCopilot, parseCopilotUser } from '../plugins/copilot/index.js'
import { loadAccounts } from '../src/config.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-15T08:00:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  collector: 'copilot',
  ...over,
})

const copilotPayload = (premium: Record<string, unknown>) => ({
  copilot_plan: 'individual',
  quota_snapshots: { premium_interactions: premium },
  quota_reset_date_utc: '2026-12-01T00:00:00Z',
})

describe('parseCopilotUser（回归：归档 PLAN §3 字段语义）', () => {
  it('percent_remaining → monthly 已用 50%', () => {
    const snap = parseCopilotUser(copilotPayload({ entitlement: 300, remaining: 150, percent_remaining: 50, unlimited: false }), CHECKED_AT)
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'monthly')
    assert.equal(snap.windows[0]?.usedPercent, 50)
    assert.equal(snap.windows[0]?.periodMs, 30 * 86_400_000)
  })

  it('unlimited 哨兵 → 0% 已用', () => {
    const snap = parseCopilotUser(copilotPayload({ unlimited: true }), CHECKED_AT)
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('无有效分母时返回错误，实际零用量仍可显示', () => {
    const invalid = parseCopilotUser(copilotPayload({ entitlement: 0, remaining: 0 }), CHECKED_AT)
    assert.equal(invalid.status, 'error')
    const unused = parseCopilotUser(copilotPayload({ entitlement: 10, remaining: 10 }), CHECKED_AT)
    assert.equal(unused.windows[0]?.usedPercent, 0)
  })
})

describe('collectCopilot', () => {
  it('fixture 兜底：解析 fixtures/copilot-user.json → xai MONTHLY 行', async () => {
    const fixtureAbs = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../fixtures/copilot-user.json',
    )
    const snap = await collectCopilot(account({ fixture: fixtureAbs, credentialEnv: 'COPILOT_TOKEN' }))
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'monthly')
    assert.equal(snap.windows[0]?.usedPercent, 50)
  })

  it('真实模式缺凭据 → error 快照并指明环境变量名', async () => {
    const saved = process.env['COPILOT_TOKEN']
    delete process.env['COPILOT_TOKEN']
    try {
      const snap = await collectCopilot(account({ credentialEnv: 'COPILOT_TOKEN' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /COPILOT_TOKEN/)
    } finally {
      if (saved !== undefined) process.env['COPILOT_TOKEN'] = saved
    }
  })

  it('真实模式：token 前缀鉴权 + 响应解析（mock fetch，无真实外呼）', async () => {
    const saved = process.env['COPILOT_TOKEN']
    process.env['COPILOT_TOKEN'] = 'gho_testtoken123'
    try {
      const calls: Array<{ url: string; headers: Record<string, string> }> = []
      const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
        const headers = (init?.headers ?? {}) as Record<string, string>
        calls.push({ url: String(url), headers })
        return new Response(JSON.stringify(copilotPayload({ entitlement: 300, remaining: 210, percent_remaining: 70, unlimited: false })), { status: 200 })
      }) as unknown as typeof fetch

      const snap = await collectCopilot(account({ credentialEnv: 'COPILOT_TOKEN' }), fakeFetch)
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.kind, 'monthly')
      assert.equal(snap.windows[0]?.usedPercent, 30) // 100 − 70
      assert.equal(calls.length, 1)
      assert.equal(calls[0]!.url, 'https://api.github.com/copilot_internal/user')
      assert.equal(calls[0]!.headers['authorization'], 'token gho_testtoken123') // token 前缀，不是 Bearer
      assert.ok(calls[0]!.headers['user-agent'])
    } finally {
      if (saved !== undefined) process.env['COPILOT_TOKEN'] = saved
      else delete process.env['COPILOT_TOKEN']
    }
  })

  it('真实模式 403 → error 快照带 gho_ 提示', async () => {
    const saved = process.env['COPILOT_TOKEN']
    process.env['COPILOT_TOKEN'] = 'ghp_pat_should_fail'
    try {
      const fakeFetch = (async () => new Response('forbidden', { status: 403 })) as unknown as typeof fetch
      const snap = await collectCopilot(account({ credentialEnv: 'COPILOT_TOKEN' }), fakeFetch)
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /gho_/)
    } finally {
      if (saved !== undefined) process.env['COPILOT_TOKEN'] = saved
      else delete process.env['COPILOT_TOKEN']
    }
  })
})

describe('config.yaml 集成：copilot 接线', () => {
  const accounts = loadAccounts()
  it('copilot-main：真实模式就绪（credentialEnv 指向 COPILOT_TOKEN，无 fixture）', () => {
    const c = accounts.find((a) => a.id === 'copilot-main')!
    assert.equal(c.collector, 'copilot')
    assert.equal(c.credentialEnv, 'COPILOT_TOKEN')
    assert.equal(c.fixture, undefined)
  })
})
