import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { collectSenseNova, parseSenseNovaPools } from '../src/collectors/sensenova.js'
import { loadAccounts } from '../src/config.js'
import { encodeClaude } from '../src/hub/encode.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-15T08:00:00.000Z'

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  provider: 'claude',
  collector: 'sensenova',
  ...over,
})

const fixtureAbs = path.join(
  path.dirname(fileURLToPath(import.meta.url)),
  '../fixtures/sensenova-pool-usage.json',
)

describe('parseSenseNovaPools（池选择 + 窗口映射）', () => {
  const resp = JSON.parse(JSON.stringify({ pools: makePools() })) as unknown

  function makePools() {
    // eslint 已禁；此处直接内联结构（与 fixture 同形，避免测试依赖文件）
    return [
      {
        id: 'pool_a',
        name: '通用积分池',
        pool_type: 'default',
        window_5h: { limit: '120000', used: '0', reset_at: '1794703716' },
        window_7d: { limit: '1200000', used: '5717.18688', reset_at: '1795074516' },
      },
      {
        id: 'pool_b',
        name: 'Flash-Lite积分池',
        pool_type: 'dedicated',
        window_5h: { limit: '120000', used: '60000', reset_at: '1794703716' },
        window_7d: { limit: '1200000', used: '0', reset_at: '1795074516' },
      },
    ]
  }

  it('poolFilter=default → 通用池：5h 已用 0%，7d 已用 0.476%', () => {
    const snap = parseSenseNovaPools(resp, { poolFilter: 'default', checkedAt: CHECKED_AT })
    assert.equal(snap.status, 'ok')
    assert.deepEqual(
      snap.windows.map((w) => [w.kind, Math.round(w.usedPercent * 1000) / 1000]),
      [
        ['session', 0],
        ['weekly', 0.476],
      ],
    )
  })

  it('poolFilter=dedicated → Flash-Lite 池：5h 已用 50%', () => {
    const snap = parseSenseNovaPools(resp, { poolFilter: 'dedicated', checkedAt: CHECKED_AT })
    assert.equal(snap.windows[0]?.usedPercent, 50)
  })

  it('重置时间：Unix 秒字符串 → ISO', () => {
    const snap = parseSenseNovaPools(resp, { poolFilter: 'default', checkedAt: CHECKED_AT })
    assert.equal(snap.windows[0]?.resetsAt, new Date(1794703716 * 1000).toISOString())
    assert.equal(snap.windows[1]?.resetsAt, new Date(1795074516 * 1000).toISOString())
  })

  it('无 poolFilter → 第一个池', () => {
    const snap = parseSenseNovaPools(resp, { checkedAt: CHECKED_AT })
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('pools 缺失 → 报错', () => {
    assert.throws(() => parseSenseNovaPools({}, { checkedAt: CHECKED_AT }), /pools/)
  })
})

describe('collectSenseNova', () => {
  it('fixture 替身（真实捕获响应）：两账号分别取到两个池', async () => {
    const main = await collect(
      account({ fixture: fixtureAbs, poolFilter: 'default', credentialEnv: 'SENSENOVA' }),
    )
    assert.equal(main.status, 'ok')
    assert.deepEqual(
      main.windows.map((w) => Math.round(w.usedPercent * 1000) / 1000),
      [0, 0.476],
    )
    const lite = await collect(
      account({ fixture: fixtureAbs, poolFilter: 'dedicated', credentialEnv: 'SENSENOVA' }),
    )
    // 真实捕获数据（2026-11-15）：Lite 池 5h 已用 0，7d 已用 378.1492/1200000 ≈ 0.0315%
    assert.equal(lite.windows[0]?.usedPercent, 0)
    assert.equal(Math.round(lite.windows[1]!.usedPercent * 1e5) / 1e5, 0.03151)
    // claude 形状编码：session + weekly 双槽位
    const encoded = encodeClaude(main)
    assert.equal(encoded?.five_hour?.utilization, 0)
    assert.ok(encoded?.seven_day?.resets_at)
  })

  it('真实模式缺凭据 → error 快照并指明两个环境变量名', async () => {
    const keys = ['SENSENOVA_API_KEY', 'SENSENOVA_CONSOLE_TOKEN'] as const
    const saved: Array<[string, string | undefined]> = keys.map((k) => [k, process.env[k]])
    for (const [k] of saved) delete process.env[k]
    try {
      const snap = await collectSenseNova(account({ credentialEnv: 'SENSENOVA' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /SENSENOVA_API_KEY/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
      }
    }
  })

  it('真实模式：优先 sk- Key，被拒后自动回退控制台 JWT（mock fetch）', async () => {
    const saved: Array<[string, string | undefined]> = [
      ['SENSENOVA_API_KEY', process.env['SENSENOVA_API_KEY']],
      ['SENSENOVA_CONSOLE_TOKEN', process.env['SENSENOVA_CONSOLE_TOKEN']],
    ]
    process.env['SENSENOVA_API_KEY'] = 'sk-sensenova-key'
    process.env['SENSENOVA_CONSOLE_TOKEN'] = 'console-jwt-token'
    try {
      const authAttempts: string[] = []
      const fakeFetch = (async (_url: string | URL, init?: RequestInit) => {
        const auth = String((init?.headers as Record<string, string>)['authorization'])
        authAttempts.push(auth)
        if (auth.endsWith('sk-sensenova-key')) {
          return new Response('unauthorized', { status: 401 })
        }
        return new Response(
          JSON.stringify({
            pools: [
              {
                pool_type: 'default',
                name: '通用积分池',
                window_5h: { limit: '120000', used: '30000', reset_at: '1794703716' },
                window_7d: { limit: '1200000', used: '600000', reset_at: '1795074516' },
              },
            ],
          }),
          { status: 200 },
        )
      }) as unknown as typeof fetch

      const snap = await collectSenseNova(account({ credentialEnv: 'SENSENOVA' }), fakeFetch)
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.usedPercent, 25) // 30000/120000
      assert.equal(snap.windows[1]?.usedPercent, 50) // 600000/1200000
      assert.equal(authAttempts.length, 2, 'sk- 被拒后应再试控制台 JWT')
      assert.match(authAttempts[0]!, /Bearer sk-sensenova-key$/)
      assert.match(authAttempts[1]!, /Bearer console-jwt-token$/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
        else delete process.env[k]
      }
    }
  })

  it('两把凭据都被拒 → error 快照带重取指引', async () => {
    const saved: Array<[string, string | undefined]> = [
      ['SENSENOVA_API_KEY', process.env['SENSENOVA_API_KEY']],
      ['SENSENOVA_CONSOLE_TOKEN', process.env['SENSENOVA_CONSOLE_TOKEN']],
    ]
    process.env['SENSENOVA_API_KEY'] = 'sk-bad'
    process.env['SENSENOVA_CONSOLE_TOKEN'] = 'jwt-bad'
    try {
      const fakeFetch = (async () => new Response('unauthorized', { status: 401 })) as unknown as typeof fetch
      const snap = await collectSenseNova(account({ credentialEnv: 'SENSENOVA' }), fakeFetch)
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /重取/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
        else delete process.env[k]
      }
    }
  })
})

describe('阶段 5 集成：config.yaml 商汤双池账号', () => {
  const accounts = loadAccounts()
  it('sensenova-main / sensenova-lite：collector=sensenova 结构接线正确', () => {
    const main = accounts.find((a) => a.id === 'sensenova-main')!
    const lite = accounts.find((a) => a.id === 'sensenova-lite')!
    assert.equal(main.collector, 'sensenova')
    assert.equal(main.provider, 'claude')
    assert.equal(main.poolFilter, 'default')
    assert.equal(lite.collector, 'sensenova')
    assert.equal(lite.poolFilter, 'dedicated')
    assert.equal(main.fixture, undefined) // 已切真实模式
    assert.equal(lite.fixture, undefined)
  })
})
