import { beforeEach, describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { createPluginRegistry } from '../src/plugins.js'
import { collectSenseNova, parseSenseNovaPools } from '../plugins/sensenova/index.js'
import { loadAccounts } from '../src/config.js'
import { resetSenseNovaAuthCache } from '../plugins/sensenova/auth.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-15T08:00:00.000Z'

// 隔离真实凭据文件：测试不应读取/轮换 ~/.config/quotahive/sensenova-token.json
beforeEach(() => {
  process.env['SENSENOVA_TOKEN_FILE'] = path.join(tmpdir(), `qh-sensenova-test-none-${process.pid}.json`)
  delete process.env['SENSENOVA_REFRESH_TOKEN']
  resetSenseNovaAuthCache()
})

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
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
      snap.windows.map((w) => [w.kind, w.label, Math.round(w.usedPercent * 1000) / 1000]),
      [
        ['session', '5小时额度', 0],
        ['weekly', '周额度', 0.476],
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
    // 5h / 7d 固定周期长度，供前端画匀速基准线
    assert.equal(snap.windows[0]?.periodMs, 5 * 3_600_000)
    assert.equal(snap.windows[1]?.periodMs, 7 * 86_400_000)
  })

  it('无 poolFilter → 第一个池', () => {
    const snap = parseSenseNovaPools(resp, { checkedAt: CHECKED_AT })
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('指定积分池不存在时返回错误', () => {
    assert.throws(
      () => parseSenseNovaPools(resp, { poolFilter: 'renamed', checkedAt: CHECKED_AT }),
      /找不到指定的积分池/,
    )
  })

  it('pools 缺失 → 报错', () => {
    assert.throws(() => parseSenseNovaPools({}, { checkedAt: CHECKED_AT }), /pools/)
  })
})

describe('collectSenseNova', () => {
  it('fixture 替身（真实捕获响应）：两账号分别取到两个池', async () => {
    const main = await collect(
      account({ fixture: fixtureAbs, params: { poolFilter: 'default' }, credentialEnv: 'SENSENOVA' }),
    )
    assert.equal(main.status, 'ok')
    assert.deepEqual(
      main.windows.map((w) => Math.round(w.usedPercent * 1000) / 1000),
      [0, 0.476],
    )
    const lite = await collect(
      account({ fixture: fixtureAbs, params: { poolFilter: 'dedicated' }, credentialEnv: 'SENSENOVA' }),
    )
    // 真实捕获数据（2026-11-15）：Lite 池 5h 已用 0，7d 已用 378.1492/1200000 ≈ 0.0315%
    assert.equal(lite.windows[0]?.usedPercent, 0)
    assert.equal(Math.round(lite.windows[1]!.usedPercent * 1e5) / 1e5, 0.03151)
    // session + weekly 双窗口
    assert.deepEqual(main.windows.map((w) => w.kind), ['session', 'weekly'])
    assert.ok(main.windows[1]?.resetsAt)
  })

  it('真实模式缺凭据 → error 快照并指明注入方式', async () => {
    const keys = ['SENSENOVA_API_KEY', 'SENSENOVA_CONSOLE_TOKEN'] as const
    const saved: Array<[string, string | undefined]> = keys.map((k) => [k, process.env[k]])
    for (const [k] of saved) delete process.env[k]
    try {
      const snap = await collectSenseNova(account({ credentialEnv: 'SENSENOVA' }))
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /refresh_token|SENSENOVA_CONSOLE_TOKEN/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
      }
    }
  })

  it('真实模式：控制台 JWT 优先，被拒后回退 sk- Key（mock fetch）', async () => {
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
        if (auth.endsWith('console-jwt-token')) {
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
      assert.equal(authAttempts.length, 2, '控制台 JWT 被拒后应回退 sk- Key')
      assert.match(authAttempts[0]!, /Bearer console-jwt-token$/)
      assert.match(authAttempts[1]!, /Bearer sk-sensenova-key$/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
        else delete process.env[k]
      }
    }
  })

  it('两把凭据都被拒 → error 快照带重新注入指引', async () => {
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
      assert.match(snap.message ?? '', /重新注入|重取/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
        else delete process.env[k]
      }
    }
  })

  it('refresh_token 轮换走 unscopedFetch，不受单账号超时信号中止影响', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'qh-sensenova-unscoped-'))
    const tokenFile = path.join(dir, 'token.json')
    const savedFile = process.env['SENSENOVA_TOKEN_FILE']
    process.env['SENSENOVA_TOKEN_FILE'] = tokenFile
    resetSenseNovaAuthCache()
    writeFileSync(
      tokenFile,
      JSON.stringify({ refresh_token: 'r1', access_token: 'expired', expires_at: Date.now() - 1000 }),
    )

    try {
      const registry = await createPluginRegistry()
      const controller = new AbortController()
      let refreshUrl = ''
      let poolUrl = ''
      let refreshAborted = false

      let refreshCount = 0
      const scopedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        poolUrl = String(input)
        const sig = init?.signal
        if (sig?.aborted) throw new Error('scoped aborted')
        return new Response(
          JSON.stringify({
            pools: [
              {
                pool_type: 'default',
                name: '通用积分池',
                window_5h: { limit: '120000', used: '0', reset_at: '1794703716' },
                window_7d: { limit: '1200000', used: '0', reset_at: '1795074516' },
              },
            ],
          }),
          { status: 200 },
        )
      }) as typeof fetch

      const unscopedFetch = (async (input: string | URL | Request, init?: RequestInit) => {
        refreshCount++
        refreshUrl = String(input)
        // 即便单账号 signal 中途 abort，refresh 请求本身的信号也未被连带中止
        controller.abort()
        refreshAborted = Boolean(init?.signal?.aborted)
        return new Response(
          JSON.stringify({
            access_token: 'access-rotated',
            refresh_token: 'r2',
            expires_in: 10800,
          }),
          { status: 200, headers: { 'content-type': 'application/json' } },
        )
      }) as typeof fetch

      const first = await registry.collect(
        account({ id: 'sensenova-main', credentialEnv: 'SENSENOVA', params: { poolFilter: 'default' } }),
        (input, init) => scopedFetch(input, { ...init, signal: controller.signal }),
        unscopedFetch,
      )

      assert.match(refreshUrl, /oauth2\/token$/)
      assert.match(poolUrl, /pool-usage$/)
      assert.equal(refreshAborted, false)
      assert.equal(first.status, 'error')
      assert.match(first.message ?? '', /scoped aborted/)
      const persisted = JSON.parse(readFileSync(tokenFile, 'utf8')) as { refresh_token: string }
      assert.equal(persisted.refresh_token, 'r2')

      // 下一次采集直接复用刚轮换成功的 access_token，不再重复消耗 r2
      const second = await registry.collect(
        account({ id: 'sensenova-main', credentialEnv: 'SENSENOVA', params: { poolFilter: 'default' } }),
        scopedFetch,
        unscopedFetch,
      )
      assert.equal(second.status, 'ok')
      assert.equal(refreshCount, 1)
    } finally {
      if (savedFile !== undefined) process.env['SENSENOVA_TOKEN_FILE'] = savedFile
      else delete process.env['SENSENOVA_TOKEN_FILE']
      resetSenseNovaAuthCache()
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe('config.yaml 集成：商汤双池账号', () => {
  const accounts = loadAccounts()
  it('sensenova-main / sensenova-lite：collector=sensenova 结构接线正确', () => {
    const main = accounts.find((a) => a.id === 'sensenova-main')!
    const lite = accounts.find((a) => a.id === 'sensenova-lite')!
    assert.equal(main.collector, 'sensenova')
    assert.equal(main.params?.['poolFilter'], 'default')
    assert.equal(lite.collector, 'sensenova')
    assert.equal(lite.params?.['poolFilter'], 'dedicated')
    assert.equal(main.fixture, undefined) // 已切真实模式
    assert.equal(lite.fixture, undefined)
  })
})
