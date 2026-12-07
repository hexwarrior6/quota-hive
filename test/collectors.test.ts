import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { collectCopilot, parseCopilotUser } from '../plugins/copilot/index.js'
import { collectManual } from '../plugins/manual/index.js'
import { loadAccounts } from '../src/config.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-14T08:00:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  collector: 'manual',
  ...over,
})

describe('parseCopilotUser（归档 PLAN §3 已确认字段）', () => {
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

  it('缺 premium_interactions → error 快照', () => {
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
        params: { staticWindows: [{ kind: 'monthly', usedPercent: 30 }] },
      }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.id, 'qiniu-main')
    assert.equal(snap.windows[0]?.usedPercent, 30)
  })

  it('缺 staticWindows → 明确报错', () => {
    assert.throws(() => collectManual(account({ id: 'x' })), /staticWindows/)
  })

  it('resetsAt 滚动占位 "+5h" → 解析为未来 ISO 时间', () => {
    const snap = collectManual(
      account({ id: 'x', params: { staticWindows: [{ kind: 'session', usedPercent: 10, resetsAt: '+5h' }] } }),
    )
    const resetsAt = snap.windows[0]?.resetsAt
    assert.ok(resetsAt)
    const diff = Date.parse(resetsAt!) - Date.parse(snap.checkedAt)
    assert.ok(diff > 4.9 * 3600 * 1000 && diff <= 5 * 3600 * 1000, `diff=${diff}`)
  })

  it('resetsAt "midnight" → 下一个本地零点', () => {
    const snap = collectManual(
      account({ id: 'x', params: { staticWindows: [{ kind: 'period', usedPercent: 10, resetsAt: 'midnight' }] } }),
    )
    const resetsAt = snap.windows[0]?.resetsAt
    assert.ok(resetsAt)
    const reset = new Date(resetsAt!)
    assert.ok(reset.getTime() > Date.parse(snap.checkedAt))
    assert.equal(reset.getHours(), 0)
    assert.equal(reset.getMinutes(), 0)
    assert.equal(reset.getSeconds(), 0)
  })
})

describe('collector 分发', () => {
  it('未知 collector → 报错并列出可用值', async () => {
    await assert.rejects(() => collect(account({ collector: 'nope' })), /未知 collector/)
  })
  // copilot 缺 fixture 不再报错：会落到真实模式分支，
  // 相关行为（缺凭据 error 快照 / mock 请求）由 test/copilot.test.ts 覆盖。
})

// 与 config.yaml 强耦合：改账号配置需同步调整这里的断言（门禁，守住"全账号"交付物）
describe('config.yaml 集成：全账号 collect 成功', () => {
  const accounts = loadAccounts()

  it('配了 8 个账号：copilot / qiniu / sensenova 双池 / tokenharbor 双账号 / kiro / openrouter', () => {
    assert.equal(accounts.length, 8)
    assert.deepEqual(accounts.map((a) => a.collector).sort(), [
      'copilot',
      'kiro',
      'openrouter',
      'qiniu',
      'sensenova',
      'sensenova',
      'tokenharbor',
      'tokenharbor',
    ])
    assert.deepEqual(
      accounts.map((a) => a.id).sort(),
      [
        'copilot-main',
        'kiro-main',
        'openrouter-main',
        'qiniu-main',
        'sensenova-lite',
        'sensenova-main',
        'tokenharbor-alt',
        'tokenharbor-main',
      ],
    )
  })

  for (const a of accounts) {
    // copilot / qiniu / sensenova 已切真实模式（需 .env 凭据），不在测试里打真实 API；
    // 其 collect 行为由各自的 fixture/mock 用例覆盖。
    if (a.collector !== 'manual') continue
    it(`${a.id}：collect 成功`, async () => {
      const snap = await collect(a)
      assert.equal(snap.status, 'ok', `${a.id}: ${snap.message ?? ''}`)
      assert.ok(snap.windows.length > 0, `${a.id} 没有窗口`)
    })
  }

  it('copilot-main：真实模式接线（credentialEnv 指向 COPILOT_TOKEN，无 fixture）', () => {
    const c = accounts.find((a) => a.id === 'copilot-main')!
    assert.equal(c.collector, 'copilot')
    assert.equal(c.credentialEnv, 'COPILOT_TOKEN')
    assert.equal(c.fixture, undefined)
  })

  it('qiniu-main：真实模式接线（AK/SK 签名，AK/SK 均走 .env 环境变量）', () => {
    const q = accounts.find((a) => a.id === 'qiniu-main')!
    assert.equal(q.collector, 'qiniu')
    assert.equal(q.credentialEnv, 'QINIU_SECRET_KEY')
    assert.equal(q.params?.['accessKey'], undefined) // AK 已从 config params 移除，改读 QINIU_ACCESS_KEY
    assert.equal(q.fixture, undefined) // 已切真实模式，不再带 fixture
  })

  it('sensenova 双池账号：真实模式接线（credentialEnv + poolFilter，无 fixture）', () => {
    for (const [id, pool] of [['sensenova-main', 'default'], ['sensenova-lite', 'dedicated']] as const) {
      const a = accounts.find((x) => x.id === id)!
      assert.equal(a.collector, 'sensenova')
      assert.equal(a.credentialEnv, 'SENSENOVA')
      assert.equal(a.params?.['poolFilter'], pool)
      assert.equal(a.fixture, undefined) // 已切真实模式
    }
  })

  it('openrouter-main：真实模式接线（credentialEnv 指向 OPENROUTER_API_KEY，无 fixture）', () => {
    const o = accounts.find((a) => a.id === 'openrouter-main')!
    assert.equal(o.collector, 'openrouter')
    assert.equal(o.credentialEnv, 'OPENROUTER_API_KEY')
    assert.equal(o.fixture, undefined)
  })

  it('config 账号 id 重复 → 报错（缓存键必须唯一）', () => {
    const tmp = path.join(tmpdir(), `quotahive-dup-${Date.now()}-${process.pid}.yaml`)
    writeFileSync(
      tmp,
      [
        'accounts:',
        '  - {id: dup, label: a, collector: manual, staticWindows: [{kind: monthly, usedPercent: 1}]}',
        '  - {id: dup, label: b, collector: manual, staticWindows: [{kind: monthly, usedPercent: 2}]}',
        '',
      ].join('\n'),
    )
    try {
      assert.throws(() => loadAccounts(tmp), /id 重复/)
    } finally {
      unlinkSync(tmp)
    }
  })
})
