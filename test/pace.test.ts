import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { pacePercent } from '../public/pace.js'

const H = 3_600_000
const NOW = 1_700_000_000_000

describe('pacePercent（匀速消耗基准线）', () => {
  it('固定周期窗口：按已流逝时间占比返回 0–100', () => {
    // 5h 窗口，还剩 5h → 刚开始，基准 0
    assert.equal(pacePercent({ resetsAt: new Date(NOW + 5 * H).toISOString(), periodMs: 5 * H }, NOW), 0)
    // 还剩 2.5h → 已过一半，基准 50
    assert.equal(pacePercent({ resetsAt: new Date(NOW + 2.5 * H).toISOString(), periodMs: 5 * H }, NOW), 50)
    // 还剩 0.5h → 基准 90
    assert.equal(pacePercent({ resetsAt: new Date(NOW + 0.5 * H).toISOString(), periodMs: 5 * H }, NOW), 90)
    // 已过重置时间（数据陈旧）→ 夹到 100
    assert.equal(pacePercent({ resetsAt: new Date(NOW - H).toISOString(), periodMs: 5 * H }, NOW), 100)
  })

  it('一次性额度窗口（无 periodMs）返回 null，不画线', () => {
    assert.equal(pacePercent({ resetsAt: new Date(NOW + 3 * H).toISOString() }, NOW), null)
  })

  it('缺 resetsAt / 非法 periodMs 返回 null', () => {
    assert.equal(pacePercent({ periodMs: 5 * H }, NOW), null)
    assert.equal(pacePercent({ resetsAt: new Date(NOW + H).toISOString(), periodMs: 0 }, NOW), null)
    assert.equal(pacePercent({ resetsAt: new Date(NOW + H).toISOString(), periodMs: -5 }, NOW), null)
    assert.equal(pacePercent(null, NOW), null)
  })
})
