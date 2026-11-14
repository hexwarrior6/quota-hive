import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { unlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { collectCopilot, parseCopilotUser } from '../src/collectors/copilot.js'
import { collectManual } from '../src/collectors/manual.js'
import { loadAccounts } from '../src/config.js'
import { encodeClaude, encodeXai } from '../src/hub/encode.js'
import type { AccountConfig } from '../src/types.js'

const encodeFor = (a: AccountConfig, snap: ReturnType<typeof collectManual>) =>
  a.provider === 'xai' ? encodeXai(snap) : encodeClaude(snap)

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

  it('resetsAt 滚动占位 "+5h" → 解析为未来 ISO 时间', () => {
    const snap = collectManual(
      account({ id: 'x', staticWindows: [{ kind: 'session', usedPercent: 10, resetsAt: '+5h' }] }),
    )
    const resetsAt = snap.windows[0]?.resetsAt
    assert.ok(resetsAt)
    const diff = Date.parse(resetsAt!) - Date.parse(snap.checkedAt)
    assert.ok(diff > 4.9 * 3600 * 1000 && diff <= 5 * 3600 * 1000, `diff=${diff}`)
  })

  it('resetsAt "midnight" → 下一个本地零点', () => {
    const snap = collectManual(
      account({ id: 'x', staticWindows: [{ kind: 'period', usedPercent: 10, resetsAt: 'midnight' }] }),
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
  // copilot 缺 fixture 不再报错：阶段 4 起会落到真实模式分支，
  // 相关行为（缺凭据 error 快照 / mock 请求）由 test/copilot.test.ts 覆盖。
})

// 与 config.yaml 强耦合：改账号配置需同步调整这里的断言（阶段门禁，守住"3 账号全链路"交付物）
describe('config.yaml 集成：全账号 auth-files → api-call → 编码', () => {
  const accounts = loadAccounts()

  it('配了 4 个账号：copilot/qiniu 挂 xai，商汤双池挂 claude（阶段 5）', () => {
    assert.equal(accounts.length, 4)
    assert.deepEqual(accounts.map((a) => a.collector).sort(), ['copilot', 'qiniu', 'sensenova', 'sensenova'])
    assert.deepEqual(
      accounts.map((a) => [a.id, a.provider]).sort((x, y) => x[0].localeCompare(y[0])),
      [
        ['copilot-main', 'xai'],
        ['qiniu-main', 'xai'],
        ['sensenova-lite', 'claude'],
        ['sensenova-main', 'claude'],
      ],
    )
  })

  for (const a of accounts) {
    // copilot / qiniu 已切真实模式（需 .env 凭据），不在测试里打真实 API；
    // 其 collect→编码行为由 test/copilot.test.ts 与 test/qiniu.test.ts 的 fixture/mock 用例覆盖。
    if (a.collector !== 'manual') continue
    it(`${a.id}：collect → ${a.provider} 编码非空`, async () => {
      const snap = await collect(a)
      assert.equal(snap.status, 'ok', `${a.id}: ${snap.message ?? ''}`)
      const encoded = encodeFor(a, snap)
      assert.ok(encoded, `${a.id} 编码结果为空`)
    })
  }

  it('copilot-main：真实模式接线（credentialEnv 指向 COPILOT_TOKEN，无 fixture）', () => {
    const c = accounts.find((a) => a.id === 'copilot-main')!
    assert.equal(c.provider, 'xai')
    assert.equal(c.collector, 'copilot')
    assert.equal(c.credentialEnv, 'COPILOT_TOKEN')
    assert.equal(c.fixture, undefined)
  })

  it('qiniu-main：真实模式接线（credentialEnv + dailyTokenLimit + modelFilter）', () => {
    const q = accounts.find((a) => a.id === 'qiniu-main')!
    assert.equal(q.provider, 'xai')
    assert.equal(q.credentialEnv, 'QINIU_API_KEY')
    assert.equal(q.dailyTokenLimit, 100_000_000)
    assert.equal(q.modelFilter, 'conatus')
    assert.equal(q.fixture, undefined) // 已切真实模式，不再带 fixture
  })

  it('sensenova 双池账号：真实模式接线（credentialEnv + poolFilter，无 fixture）', () => {
    for (const [id, pool] of [['sensenova-main', 'default'], ['sensenova-lite', 'dedicated']] as const) {
      const a = accounts.find((x) => x.id === id)!
      assert.equal(a.collector, 'sensenova')
      assert.equal(a.provider, 'claude')
      assert.equal(a.credentialEnv, 'SENSENOVA')
      assert.equal(a.poolFilter, pool)
      assert.equal(a.fixture, undefined) // 已切真实模式
    }
  })

  it('config 账号 id 重复 → 报错（auth_index / 缓存键必须唯一）', () => {
    const tmp = path.join(tmpdir(), `t3q-dup-${Date.now()}-${process.pid}.yaml`)
    writeFileSync(
      tmp,
      [
        'accounts:',
        '  - {id: dup, label: a, provider: xai, collector: manual, staticWindows: [{kind: monthly, usedPercent: 1}]}',
        '  - {id: dup, label: b, provider: xai, collector: manual, staticWindows: [{kind: monthly, usedPercent: 2}]}',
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
