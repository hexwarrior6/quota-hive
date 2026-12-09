import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { cpSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { collectKiro, parseKiroUsage } from '../plugins/kiro/index.js'
import {
  getKiroAccessToken,
  kiroProfileArn,
  refreshKiroToken,
  resetKiroAuthCache,
  setKiroTokenFileForTest,
} from '../plugins/kiro/auth.js'
import type { AccountConfig } from '../src/types.js'

const CHECKED_AT = '2026-12-08T10:00:00.000Z'
const FIXTURES = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../fixtures')

const account = (over: Partial<AccountConfig> = {}): AccountConfig => ({
  id: 'kiro-main',
  label: 'Kiro · 学生账号',
  collector: 'kiro',
  ...over,
})

/** 把 fixtures/<name> 拷到临时目录返回路径（防止续期回写污染仓库 fixture）。 */
function tempTokenFile(name: string): { path: string; cleanup: () => void } {
  const dir = mkdtempSync(path.join(tmpdir(), 'qh-kiro-'))
  const p = path.join(dir, 'kiro-token.json')
  cpSync(path.join(FIXTURES, name), p)
  return { path: p, cleanup: () => rmSync(dir, { recursive: true, force: true }) }
}

describe('parseKiroUsage', () => {
  it('区分缺失用量与显式零用量', () => {
    const credit = { resourceType: 'CREDIT', usageLimit: 100 }
    assert.throws(
      () => parseKiroUsage({ usageBreakdownList: [credit] }, { checkedAt: CHECKED_AT }),
      /缺少有效使用量/,
    )
    const snap = parseKiroUsage(
      { usageBreakdownList: [{ ...credit, currentUsage: 0 }] },
      { checkedAt: CHECKED_AT },
    )
    assert.equal(snap.windows[0]?.usedPercent, 0)
  })

  it('解析套餐 CREDIT 窗口 + ACTIVE 活动赠送窗口（跳过 EXPIRED）', () => {
    const resp = {
      nextDateReset: 1798761600.0,
      subscriptionInfo: { subscriptionTitle: 'KIRO STUDENT' },
      usageBreakdownList: [
        {
          resourceType: 'CREDIT',
          currentUsageWithPrecision: 250,
          usageLimitWithPrecision: 1000,
          nextDateReset: 1798761600.0,
          bonuses: [
            {
              displayName: 'kiroween2-6',
              status: 'ACTIVE',
              currentUsage: 1000,
              usageLimit: 4000,
              expiresAt: 1798790400.0,
            },
            {
              displayName: 'old',
              status: 'EXPIRED',
              currentUsage: 10,
              usageLimit: 100,
              expiresAt: 1700000000.0,
            },
          ],
        },
      ],
    }
    const snap = parseKiroUsage(resp, { checkedAt: CHECKED_AT })
    assert.equal(snap.status, 'ok')
    assert.equal(snap.platform, 'kiro')
    assert.equal(snap.windows.length, 2)
    // 套餐：250/1000 = 25%
    assert.deepEqual(snap.windows[0], {
      kind: 'monthly',
      label: 'KIRO STUDENT 套餐额度',
      usedPercent: 25,
      resetsAt: '2027-01-01T00:00:00.000Z',
      periodMs: 30 * 86_400_000,
    })
    // 活动赠送：1000/4000 = 25%
    assert.equal(snap.windows[1]?.kind, 'period')
    assert.equal(snap.windows[1]?.usedPercent, 25)
    assert.equal(snap.windows[1]?.resetsAt, '2027-01-01T08:00:00.000Z')
    assert.equal(snap.balance, undefined)
  })

  it('usageBreakdownList 缺失 → 抛错', () => {
    assert.throws(() => parseKiroUsage({}, { checkedAt: CHECKED_AT }), /usageBreakdownList/)
  })

  it('limit 为 0 的 CREDIT 被跳过', () => {
    const resp = {
      usageBreakdownList: [{ resourceType: 'CREDIT', currentUsage: 0, usageLimit: 0 }],
    }
    assert.throws(() => parseKiroUsage(resp, { checkedAt: CHECKED_AT }), /可展示的额度窗口/)
  })
})

describe('collectKiro', () => {
  it('fixture 模式解析 fixtures/kiro.json', async () => {
    const snap = await collectKiro(account({ fixture: path.join(FIXTURES, 'kiro.json') }))
    assert.equal(snap.status, 'ok')
    assert.equal(snap.platformName, 'Kiro')
    assert.equal(snap.monogram, 'Ki')
    assert.equal(snap.windows[0]?.kind, 'monthly')
    // 123.45 / 1000 ≈ 12.35%
    assert.ok(Math.abs((snap.windows[0]?.usedPercent ?? 0) - 12.345) < 0.01)
    assert.equal(snap.windows[1]?.label, '活动赠送 · kiroween2-6')
    assert.equal(snap.windows.length, 2)
  })

  it('缺凭据 → 返回 error 快照并提示注入命令', async () => {
    const savedFile = process.env['KIRO_TOKEN_FILE']
    const savedSeed = process.env['KIRO_SOCIAL_TOKEN']
    delete process.env['KIRO_SOCIAL_TOKEN']
    setKiroTokenFileForTest('/nonexistent/kiro-token.json')
    try {
      const snap = await collectKiro(account())
      assert.equal(snap.status, 'error')
      assert.match(snap.message ?? '', /kiro:token/)
    } finally {
      if (savedFile !== undefined) process.env['KIRO_TOKEN_FILE'] = savedFile
      else setKiroTokenFileForTest(null)
      if (savedSeed !== undefined) process.env['KIRO_SOCIAL_TOKEN'] = savedSeed
      resetKiroAuthCache()
    }
  })

  it('token 未过期直接复用（不再刷新），调用 GetUsageLimits（mock fetch）', async () => {
    const tmp = tempTokenFile('kiro-token-valid.json')
    const savedFile = process.env['KIRO_TOKEN_FILE']
    setKiroTokenFileForTest(tmp.path)
    try {
      const calls: string[] = []
      const targets: string[] = []
      const fakeFetch: typeof fetch = async (url, init) => {
        const u = String(url)
        calls.push(u)
        if (u.includes('auth.desktop.kiro.dev')) {
          throw new Error('token 未过期不应触发刷新')
        }
        assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer at-valid')
        targets.push(String(new Headers(init?.headers).get('x-amz-target')))
        return Response.json({
          nextDateReset: 1798761600.0,
          subscriptionInfo: { subscriptionTitle: 'KIRO STUDENT' },
          usageBreakdownList: [
            {
              resourceType: 'CREDIT',
              currentUsageWithPrecision: 0,
              usageLimitWithPrecision: 1000,
              nextDateReset: 1798761600.0,
              bonuses: [],
            },
          ],
        })
      }
      const snap = await collectKiro(account(), fakeFetch)
      assert.equal(snap.status, 'ok')
      assert.equal(snap.windows.length, 1)
      assert.equal(snap.windows[0]?.usedPercent, 0)
      assert.deepEqual(calls, ['https://codewhisperer.us-east-1.amazonaws.com/'])
      assert.deepEqual(targets, ['AmazonCodeWhispererService.GetUsageLimits'])
    } finally {
      if (savedFile !== undefined) process.env['KIRO_TOKEN_FILE'] = savedFile
      else setKiroTokenFileForTest(null)
      resetKiroAuthCache()
      tmp.cleanup()
    }
  })

  it('access_token 过期 → 先自动刷新（mock fetch）再查询，refresh_token 不轮换', async () => {
    const tmp = tempTokenFile('kiro-token-expired.json')
    const savedFile = process.env['KIRO_TOKEN_FILE']
    setKiroTokenFileForTest(tmp.path)
    try {
      let usageCalls = 0
      let refreshCalls = 0
      const fakeFetch: typeof fetch = async (url, init) => {
        const u = String(url)
        if (u.includes('auth.desktop.kiro.dev')) {
          refreshCalls++
          const body = JSON.parse(String(init?.body ?? '{}'))
          assert.equal(body.refreshToken, 'rt-expired')
          return Response.json({
            accessToken: 'at-new',
            expiresIn: 3600,
            profileArn: 'arn:aws:codewhisperer:us-east-1:000000000000:profile/EXAMPLEARN00',
            refreshToken: 'rt-expired', // 不轮换
          })
        }
        usageCalls++
        // 过期 token 会被主动续期，查询始终使用新的 access_token
        const auth = new Headers(init?.headers).get('authorization')
        assert.equal(auth, 'Bearer at-new')
        return Response.json({
          nextDateReset: 1798761600.0,
          subscriptionInfo: { subscriptionTitle: 'KIRO STUDENT' },
          usageBreakdownList: [
            {
              resourceType: 'CREDIT',
              currentUsageWithPrecision: 0,
              usageLimitWithPrecision: 1000,
              nextDateReset: 1798761600.0,
              bonuses: [],
            },
          ],
        })
      }
      const snap = await collectKiro(account(), fakeFetch)
      assert.equal(snap.status, 'ok')
      assert.equal(refreshCalls, 1)
      assert.equal(usageCalls, 1)
    } finally {
      if (savedFile !== undefined) process.env['KIRO_TOKEN_FILE'] = savedFile
      else setKiroTokenFileForTest(null)
      resetKiroAuthCache()
      tmp.cleanup()
    }
  })
})

describe('kiro auth helpers', () => {
  it('getKiroAccessToken/refreshKiroToken/kiroProfileArn（mock fetch）', async () => {
    const tmp = tempTokenFile('kiro-token-expired.json')
    const savedFile = process.env['KIRO_TOKEN_FILE']
    setKiroTokenFileForTest(tmp.path)
    try {
      let refreshed = 0
      const fakeFetch: typeof fetch = (async () => {
        refreshed++
        return Response.json({
          accessToken: 'at-x',
          expiresIn: 3600,
          profileArn: 'arn:aws:codewhisperer:us-east-1:000000000000:profile/EXAMPLEARN00',
          refreshToken: 'rt-expired',
        })
      }) as unknown as typeof fetch
      assert.equal(
        kiroProfileArn(),
        'arn:aws:codewhisperer:us-east-1:000000000000:profile/EXAMPLEARN00',
      )
      const access = await getKiroAccessToken(fakeFetch)
      assert.equal(access, 'at-x')
      assert.equal(refreshed, 1)
      const again = await refreshKiroToken(fakeFetch)
      assert.equal(again, 'at-x')
    } finally {
      if (savedFile !== undefined) process.env['KIRO_TOKEN_FILE'] = savedFile
      else setKiroTokenFileForTest(null)
      resetKiroAuthCache()
      tmp.cleanup()
    }
  })
})
