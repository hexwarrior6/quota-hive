import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collect } from '../src/collectors/index.js'
import { collectQiniu, parseQiniuTokenUsage } from '../src/collectors/qiniu.js'
import { loadAccounts } from '../src/config.js'
import { encodeXai } from '../src/hub/encode.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-11-15T08:00:00.000Z'
const NOW = new Date(CHECKED_AT)

const account = (over: Partial<AccountConfig>): AccountConfig => ({
  id: 't',
  label: 't',
  provider: 'xai',
  collector: 'qiniu',
  ...over,
})

const usageResp = (body: Record<string, unknown>) => ({ status: true, data: body.data ?? body })

describe('parseQiniuTokenUsage（配置总额 − 当日 Token 消耗）', () => {
  it('items kToken 求和 ×1000 → 已用百分比（1.53M / 1 亿 = 1.53%）', () => {
    const snap = parseQiniuTokenUsage(
      usageResp({
        data: [
          {
            id: 'qiniu/conatus-free',
            name: 'Conatus Free',
            items: [
              { name: '输入 Token', unit: 'kToken', total: 1500 },
              { name: '输出 Token', unit: 'kToken', total: 30 },
            ],
          },
        ],
      }),
      { dailyTokenLimit: 100_000_000, checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.usedPercent, 1.53)
    const resetsAt = snap.windows[0]?.resetsAt
    assert.ok(resetsAt)
    assert.equal(new Date(resetsAt!).getHours(), 0) // 本地零点
  })

  it('modelFilter 只统计匹配的模型', () => {
    const snap = parseQiniuTokenUsage(
      usageResp({
        data: [
          { id: 'qiniu/conatus-free', name: 'Conatus Free', items: [{ unit: 'kToken', total: 1500 }] },
          { id: 'other/paid-model', name: 'Paid', items: [{ unit: 'kToken', total: 999999 }] },
        ],
      }),
      { dailyTokenLimit: 100_000_000, modelFilter: 'conatus', checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.windows[0]?.usedPercent, 1.5)
  })

  it('无消耗（data 空）→ 0% 已用', () => {
    const snap = parseQiniuTokenUsage(usageResp({ data: [] }), {
      dailyTokenLimit: 100_000_000,
      checkedAt: CHECKED_AT,
      now: NOW,
    })
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('超限收敛到 100%', () => {
    const snap = parseQiniuTokenUsage(
      usageResp({ data: [{ items: [{ unit: 'kToken', total: 200_000 }] }] }), // 2 亿 > 1 亿
      { dailyTokenLimit: 100_000_000, checkedAt: CHECKED_AT, now: NOW },
    )
    assert.equal(snap.windows[0]?.usedPercent, 100)
  })
})

describe('collectQiniu', () => {
  it('fixture 替身：解析 fixtures/qiniu-responses.json，不发任何对外请求', async () => {
    const fixtureAbs = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../fixtures/qiniu-responses.json',
    )
    const snap = await collect(
      account({
        fixture: fixtureAbs,
        dailyTokenLimit: 100_000_000,
        modelFilter: 'conatus',
        credentialEnv: 'QINIU_API_KEY',
      }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(snap.windows[0]?.kind, 'period')
    assert.equal(snap.windows[0]?.usedPercent, 1.53)
    const encoded = encodeXai(snap)
    assert.equal(encoded?.config.currentPeriod?.type, 'USAGE_PERIOD_TYPE_DAILY')
    assert.ok(encoded?.config.currentPeriod?.end)
  })

  it('真实模式缺凭据 → error 快照并指明环境变量名（不炸进程，T3 可见）', async () => {
    const keys = ['QINIU_API_KEY'] as const
    const saved: Array<[string, string | undefined]> = keys.map((k) => [k, process.env[k]])
    for (const [k] of saved) delete process.env[k]
    try {
      const snap = await collectQiniu(
        account({ credentialEnv: 'QINIU_API_KEY', dailyTokenLimit: 100_000_000 }),
      )
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /QINIU_API_KEY/)
    } finally {
      for (const [k, v] of saved) {
        if (v !== undefined) process.env[k] = v
      }
    }
  })

  it('真实模式：Bearer 请求 → 响应正确解析（mock fetch，无真实外呼）', async () => {
    const saved = process.env['QINIU_API_KEY']
    process.env['QINIU_API_KEY'] = 'sk-testkey123'
    try {
      const calls: Array<{ url: string; auth: string }> = []
      const fakeFetch = (async (url: string | URL, init?: RequestInit) => {
        calls.push({
          url: String(url),
          auth: String((init?.headers as Record<string, string>)['authorization']),
        })
        return new Response(
          JSON.stringify({
            status: true,
            data: [
              {
                id: 'qiniu/conatus-free',
                name: 'Conatus Free',
                items: [{ name: '输入 Token', unit: 'kToken', total: 500 }],
              },
            ],
          }),
          { status: 200 },
        )
      }) as unknown as typeof fetch

      const snap = await collectQiniu(
        account({ credentialEnv: 'QINIU_API_KEY', dailyTokenLimit: 100_000_000, modelFilter: 'conatus' }),
        fakeFetch,
      )
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows[0]?.usedPercent, 0.5) // 500k = 0.5M / 1 亿
      assert.equal(calls.length, 1, '只调用量端点')
      assert.match(calls[0]!.url, /granularity=day/)
      assert.match(calls[0]!.url, /start=\d{4}-\d{2}-\d{2}T00%3A00%3A00%2B08%3A00/)
      assert.equal(calls[0]!.auth, 'Bearer sk-testkey123')
    } finally {
      if (saved !== undefined) process.env['QINIU_API_KEY'] = saved
      else delete process.env['QINIU_API_KEY']
    }
  })

  it('缺 dailyTokenLimit → 明确报错（赠送上限需配置）', async () => {
    const snap = await collectQiniu(account({ credentialEnv: 'QINIU_API_KEY' }), async () => {
      throw new Error('不应发起请求')
    })
    assert.equal(snap.status, 'error')
    assert.match(snap.message ?? '', /dailyTokenLimit/)
  })
})

describe('阶段 4 集成：config.yaml 三账号（qiniu 换真 collector）', () => {
  const accounts = loadAccounts()
  it('qiniu-main 的 collector 已指向 qiniu，且配置了每日 Token 总额', () => {
    const q = accounts.find((a) => a.id === 'qiniu-main')!
    assert.equal(q.collector, 'qiniu')
    assert.equal(q.dailyTokenLimit, 100_000_000)
    assert.equal(q.modelFilter, 'conatus')
  })
  it('全链路（合成 fixture 账号）：collect → encodeXai DAILY', async () => {
    const fixtureAbs = path.join(
      path.dirname(fileURLToPath(import.meta.url)),
      '../fixtures/qiniu-responses.json',
    )
    const snap = await collect(
      account({
        fixture: fixtureAbs,
        dailyTokenLimit: 100_000_000,
        modelFilter: 'conatus',
        credentialEnv: 'QINIU_API_KEY',
      }),
    )
    assert.equal(snap.status, 'ok')
    assert.equal(encodeXai(snap)?.config.currentPeriod?.type, 'USAGE_PERIOD_TYPE_DAILY')
  })
})
