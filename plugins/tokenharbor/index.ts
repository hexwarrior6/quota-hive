// Token Harbor 插件（plugins/tokenharbor/index.ts）
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../src/kit.js'

const FREE_TIER_URL = 'https://tokenharbor.ai/api/me/free-tier'
const WALLET_LIVE_URL = 'https://tokenharbor.ai/api/wallet/live'
const MANIFEST_META = {
  id: 'tokenharbor',
  name: 'Token Harbor',
  monogram: 'TH',
  platform: 'tokenharbor',
}

function parseIsoTime(raw: string | undefined): string | undefined {
  if (!raw || Number.isNaN(Date.parse(raw))) return undefined
  return new Date(raw).toISOString()
}

export function parseTokenHarborResponse(
  freeTierResp: unknown,
  walletResp: unknown,
  opts: { checkedAt: string; includeFreeAllowance?: boolean },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const ft = (freeTierResp ?? null) as Record<string, unknown> | null
  if (!ft || ft['ok'] !== true) {
    throw new Error('Token Harbor /api/me/free-tier 响应无效或未登录（ok !== true）')
  }

  const resetsAt = parseIsoTime(str(ft['reset_at']) ?? str(ft['period_ends_at']))
  const windows: QuotaWindow[] = []

  const planUsedPct = num(ft['plan_used_pct'])
  if (ft['on_plan'] === true && planUsedPct !== undefined) {
    windows.push({
      kind: 'weekly',
      label: '订阅周额度',
      usedPercent: clampPercent(planUsedPct),
      ...(resetsAt ? { resetsAt } : {}),
    })
  }

  const includeFreeAllowance = opts.includeFreeAllowance !== false
  const freeUsedPct = num(ft['used_pct'])
  if (includeFreeAllowance && freeUsedPct !== undefined) {
    windows.push({
      kind: 'period',
      label: '免费模型额度',
      usedPercent: clampPercent(freeUsedPct),
      ...(resetsAt ? { resetsAt } : {}),
    })
  }

  const walletRoot = (walletResp as { wallet?: Record<string, unknown> } | undefined)?.wallet
  let balance: { value: number; currency: string } | undefined
  if (walletRoot && typeof walletRoot === 'object') {
    const totalUsd =
      (num(walletRoot['balance_paid']) ?? 0) +
      (num(walletRoot['balance_trial']) ?? 0) +
      (num(walletRoot['balance_bonus']) ?? 0)
    balance = {
      value: Math.round(totalUsd * 10000) / 10000,
      currency: 'USD',
    }
  }

  if (windows.length === 0 && !balance) {
    throw new Error('Token Harbor 响应缺少可用的额度窗口与钱包余额字段')
  }

  return {
    platform: 'tokenharbor',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows,
    ...(balance ? { balance } : {}),
  }
}

async function fetchAuthedJson(
  url: string,
  cookie: string,
  fetchImpl: typeof fetch,
  label: string,
): Promise<unknown> {
  const res = await fetchImpl(url, {
    headers: {
      cookie,
      accept: 'application/json',
      'user-agent': 'QuotaHive',
    },
  })
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `Token Harbor 登录态已失效或被拒绝（HTTP ${res.status}）：请重新从浏览器复制 tokenharbor.ai 的 Cookie 更新环境变量`,
    )
  }
  if (!res.ok) {
    throw new Error(`Token Harbor ${label} HTTP ${res.status}`)
  }
  return res.json()
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let freeTierResp: unknown
    let walletResp: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      freeTierResp = fixtureData['freeTier'] ?? fixtureData
      walletResp = fixtureData['wallet']
    } else {
      const cookie = ctx.requireEnv(
        'Token Harbor 已登录页面的请求 Cookie 头（从浏览器 DevTools 复制）',
      )
      ;[freeTierResp, walletResp] = await Promise.all([
        fetchAuthedJson(FREE_TIER_URL, cookie, ctx.fetch, '/api/me/free-tier'),
        fetchAuthedJson(WALLET_LIVE_URL, cookie, ctx.fetch, '/api/wallet/live'),
      ])
    }

    const includeFreeAllowance = account.params?.['includeFreeAllowance'] !== false
    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseTokenHarborResponse(freeTierResp, walletResp, {
        checkedAt: ctx.checkedAt,
        includeFreeAllowance,
      }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectTokenHarbor(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
