import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { detectShape, encodeClaude, encodeXai } from '../src/hub/encode.js'
import { CLAUDE_URL, CODEX_URL, fixture, XAI_URL } from './helpers.js'

describe('detectShape：url 只判形状，不转发', () => {
  it('grok.com → xai', () => {
    assert.equal(detectShape(XAI_URL), 'xai')
  })
  it('anthropic.com → claude', () => {
    assert.equal(detectShape(CLAUDE_URL), 'claude')
  })
  it('chatgpt.com → codex', () => {
    assert.equal(detectShape(CODEX_URL), 'codex')
  })
  it('相似域名不误判', () => {
    assert.equal(detectShape('https://notgrok.com/v1/billing'), null)
    assert.equal(detectShape(`https://evil.com/?u=${XAI_URL}`), null)
  })
  it('非法 url → null', () => {
    assert.equal(detectShape('::::'), null)
  })
})

describe('encodeXai（xai 形状，本期唯一）', () => {
  it('月度窗口 → creditUsagePercent + USAGE_PERIOD_TYPE_MONTHLY + 重置时间', () => {
    const encoded = encodeXai(fixture('snapshot-monthly.json'))
    assert.ok(encoded)
    assert.equal(encoded.config.creditUsagePercent, 42.5)
    assert.equal(encoded.config.currentPeriod?.type, 'USAGE_PERIOD_TYPE_MONTHLY')
    assert.equal(encoded.config.currentPeriod?.end, '2026-12-01T00:00:00.000Z')
    // start 只是回填展示：end 往前推一个窗口（30 天）
    assert.equal(encoded.config.currentPeriod?.start, '2026-11-01T00:00:00.000Z')
  })

  it('没有月度窗口时退回周度', () => {
    const encoded = encodeXai(fixture('snapshot-weekly.json'))
    assert.ok(encoded)
    assert.equal(encoded.config.creditUsagePercent, 66.6)
    assert.equal(encoded.config.currentPeriod?.type, 'USAGE_PERIOD_TYPE_WEEKLY')
    assert.equal(encoded.config.currentPeriod?.end, '2026-11-16T00:00:00.000Z')
  })

  it('period 窗口 → USAGE_PERIOD_TYPE_DAILY（T3 kind other，行标题 "Subscription"）', () => {
    const base = fixture('snapshot-monthly.json')
    const encoded = encodeXai({
      ...base,
      windows: [{ kind: 'period', usedPercent: 30, resetsAt: '2026-11-15T00:00:00.000Z' }],
    })
    assert.ok(encoded)
    assert.equal(encoded.config.creditUsagePercent, 30)
    assert.equal(encoded.config.currentPeriod?.type, 'USAGE_PERIOD_TYPE_DAILY')
    assert.equal(encoded.config.currentPeriod?.end, '2026-11-15T00:00:00.000Z')
    // start = end − 1 天（period 按“每日窗口”回填）
    assert.equal(encoded.config.currentPeriod?.start, '2026-11-14T00:00:00.000Z')
  })

  it('usedPercent 收敛到 0–100', () => {
    const base = fixture('snapshot-monthly.json')
    const over = encodeXai({ ...base, windows: [{ kind: 'monthly', usedPercent: 137.5 }] })
    const under = encodeXai({ ...base, windows: [{ kind: 'monthly', usedPercent: -8 }] })
    assert.equal(over?.config.creditUsagePercent, 100)
    assert.equal(under?.config.creditUsagePercent, 0)
  })

  it('余额型快照（无窗口）→ null → 上层返回 502', () => {
    assert.equal(encodeXai(fixture('snapshot-balance-only.json')), null)
  })

  it('窗口没有 resetsAt 时省略 currentPeriod（重置时间未知）', () => {
    const base = fixture('snapshot-monthly.json')
    const encoded = encodeXai({ ...base, windows: [{ kind: 'monthly', usedPercent: 10 }] })
    assert.ok(encoded)
    assert.equal(encoded.config.creditUsagePercent, 10)
    assert.equal(encoded.config.currentPeriod, undefined)
  })
})

describe('encodeClaude（claude 形状：5h + 周双窗口）', () => {
  it('session → five_hour，weekly → seven_day，月度 → extra_usage（三槽位并存）', () => {
    const encoded = encodeClaude(fixture('snapshot-monthly.json'))
    assert.ok(encoded)
    assert.equal(encoded.five_hour?.utilization, 20)
    assert.equal(encoded.five_hour?.resets_at, '2026-11-13T09:00:00.000Z')
    assert.equal(encoded.seven_day?.utilization, 55)
    assert.equal(encoded.seven_day?.resets_at, '2026-11-16T00:00:00.000Z')
    assert.deepEqual(encoded.extra_usage, {
      is_enabled: true,
      monthly_limit: null,
      used_credits: null,
      utilization: 42.5,
    })
    assert.deepEqual(encoded.limits, [])
  })

  it('只有月度窗口 → extra_usage（"Monthly spend" 行），四字段齐全、不携带重置时间', () => {
    const base = fixture('snapshot-monthly.json')
    const encoded = encodeClaude({ ...base, windows: [{ kind: 'monthly', usedPercent: 30 }] })
    assert.ok(encoded)
    assert.equal(encoded.five_hour, undefined)
    assert.deepEqual(encoded.extra_usage, {
      is_enabled: true,
      monthly_limit: null,
      used_credits: null,
      utilization: 30,
    })
  })

  it('完全无窗口 → null → 上层 502', () => {
    assert.equal(encodeClaude(fixture('snapshot-balance-only.json')), null)
  })

  it('窗口缺 resetsAt → resets_at 为 null（官方允许）', () => {
    const base = fixture('snapshot-monthly.json')
    const encoded = encodeClaude({ ...base, windows: [{ kind: 'session', usedPercent: 33 }] })
    assert.equal(encoded?.five_hour?.utilization, 33)
    assert.equal(encoded?.five_hour?.resets_at, null)
    assert.equal(encoded?.seven_day, undefined)
  })
})
