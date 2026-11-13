import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { collect } from '../src/collectors/index.js'
import { collectCopilot, parseCopilotUser } from '../src/collectors/copilot.js'
import { collectManual } from '../src/collectors/manual.js'
import { loadAccounts } from '../src/config.js'
import { encodeClaude, encodeXai } from '../src/hub/encode.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-14T08:00:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  provider: 'xai',
  collector: 'manual',
  ...over,
})

describe('parseCopilotUser（PLAN §3 已确认字段）', () => {
  it('percent_remaining → monthly 窗口（已用 = 100 − 剩余）', () => {
    const snap = parseCopilotUser(
      {
        quota_snapshots: {
          premium_interactions: { entitlement: 300, remaining: 150, percent_remaining: 50, unlimited: false },
        },
        quota_reset_date_utc: '2026-12-01T00:00:00Z',
      },
      CHECKED_AT,
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'monthly')
    assert.equal(snap.windows[0]?.usedPercent, 50)
    assert.equal(snap.windows[0]?.resetsAt, '2026-12-01T00:00:00.000Z')
  })

  it('percent_remaining 缺失时退回 entitlement/remaining 换算', () => {
    const snap = parseCopilotUser(
      { quota_snapshots: { premium_interactions: { entitlement: 300, remaining: 90, unlimited: false } } },
      CHECKED_AT,
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.usedPercent, 70)
    assert.equal(snap.windows[0]?.resetsAt, undefined)
  })

  it('unlimited: true 是哨兵值 → 按 0% 已用展示，不拿数字硬算', () => {
    const snap = parseCopilotUser(
      {
        quota_snapshots: {
          premium_interactions: { entitlement: 0, remaining: 0, percent_remaining: 99, unlimited: true },
        },
      },
      CHECKED_AT,
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('缺 premium_interactions → error 快照（T3 标 unavailable）', () => {
    const snap = parseCopilotUser({ quota_snapshots: {} }, CHECKED_AT)
    assert.equal(snap.status, 'error')
    assert.match(snap.message ?? '', /premium_interactions/)
    assert.deepEqual(snap.windows, [])
  })
})

describe('manual collector（静态占位）', () => {
  it('staticWindows 原样产出快照', () => {
    const snap = collectManual(
      account({
        id: 'qiniu-main',
        label: '七牛云 · 主账号',
        staticWindows: [{ kind: 'monthly', usedPercent: 30 }],
      }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.id, 'qiniu-main')
    assert.equal(snap.windows[0]?.usedPercent, 30)
  })

  it('缺 staticWindows → 明确报错', () => {
    assert.throws(() => collectManual(account({ id: 'x' })), /staticWindows/)
  })
})

describe('collector 分发', () => {
  it('未知 collector → 报错并列出可用值', async () => {
    await assert.rejects(() => collect(account({ collector: 'nope' })), /未知 collector/)
  })

  it('copilot 缺 fixture → 报错（阶段 4 才接真实上游）', async () => {
    await assert.rejects(() => collectCopilot(account({ collector: 'copilot' })), /fixture/)
  })
})

// 与 config.yaml 强耦合：改账号配置需同步调整这里的断言（阶段门禁，守住"3 账号全链路"交付物）
describe('阶段 2 集成：config.yaml 三账号走通 auth-files → api-call → 编码', () => {
  const accounts = loadAccounts()

  it('配了 3 个账号：copilot ×1 + manual ×2，provider xai ×2 + claude ×1', () => {
    assert.equal(accounts.length, 3)
    assert.deepEqual(accounts.map((a) => a.collector).sort(), ['copilot', 'manual', 'manual'])
    assert.deepEqual(accounts.map((a) => a.provider).sort(), ['claude', 'xai', 'xai'])
  })

  for (const a of accounts) {
    it(`${a.id}：collect → ${a.provider} 编码非空`, async () => {
      const snap = await collect(a)
      assert.equal(snap.status, 'ok', `${a.id}: ${snap.message ?? ''}`)
      const encoded = a.provider === 'xai' ? encodeXai(snap) : encodeClaude(snap)
      assert.ok(encoded, `${a.id} 编码结果为空`)
    })
  }

  it('copilot-main：Monthly 已用 50%（fixture），重置 2026-12-01', async () => {
    const snap = await collect(accounts.find((a) => a.id === 'copilot-main')!)
    assert.equal(snap.windows[0]?.usedPercent, 50)
    assert.equal(snap.windows[0]?.resetsAt, '2026-12-01T00:00:00.000Z')
  })

  it('qiniu-main：Monthly 已用 30%（静态占位）', async () => {
    const snap = await collect(accounts.find((a) => a.id === 'qiniu-main')!)
    assert.equal(snap.windows[0]?.usedPercent, 30)
  })

  it('sensenova-main：Session 已用 45%（claude 形状 five_hour）', async () => {
    const snap = await collect(accounts.find((a) => a.id === 'sensenova-main')!)
    const encoded = encodeClaude(snap)
    assert.equal(encoded?.five_hour?.utilization, 45)
    assert.equal(encoded?.five_hour?.resets_at, null) // 5h 滚动窗口重置时间未知
  })
})
