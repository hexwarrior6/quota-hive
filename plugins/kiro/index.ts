// Kiro（Amazon Q Developer / CodeWhisperer）额度插件（plugins/kiro/index.ts）
//
// 数据源：GetUsageLimits（kiro-cli 自己的 /usage 也调它）。返回 usageBreakdownList：
//   - resourceType=CREDIT：本周期套餐额度（KIRO STUDENT 为 1000 credits / 月）
//   - bonuses[]：活动赠送额度（每个自带 usageLimit 与 expiresAt）
// 凭据：refresh_token + profile_arn，见 auth.ts（refresh_token 实测不轮换，可长期复用）。
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../src/kit.js'
import {
  getKiroAccessToken,
  hasKiroCredential,
  kiroProfileArn,
  kiroUsageEndpoint,
  KIRO_USAGE_TARGET,
  refreshKiroToken,
} from './auth.js'

const MANIFEST_META = {
  id: 'kiro',
  name: 'Kiro',
  monogram: 'Ki',
  platform: 'kiro',
}

interface BonusInfo {
  displayName?: unknown
  bonusCode?: unknown
  status?: unknown
  currentUsage?: unknown
  usageLimit?: unknown
  expiresAt?: unknown
}

interface UsageBreakdown {
  resourceType?: unknown
  displayName?: unknown
  displayNamePlural?: unknown
  currentUsage?: unknown
  currentUsageWithPrecision?: unknown
  usageLimit?: unknown
  usageLimitWithPrecision?: unknown
  nextDateReset?: unknown
  bonuses?: BonusInfo[]
}

interface UsageLimitsResponse {
  usageBreakdownList?: UsageBreakdown[]
  nextDateReset?: unknown
  subscriptionInfo?: { subscriptionTitle?: unknown }
  userInfo?: { email?: unknown }
}

const firstNum = (...vals: unknown[]): number | undefined => {
  for (const v of vals) {
    const n = num(v)
    if (n !== undefined) return n
  }
  return undefined
}

function epochToIso(secs: unknown): string | undefined {
  const n = num(secs)
  if (n === undefined || n <= 0) return undefined
  // nextDateReset/expiresAt 是秒级 epoch
  return new Date(n * 1000).toISOString()
}

export function parseKiroUsage(
  resp: unknown,
  opts: { checkedAt: string },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const body = resp as UsageLimitsResponse | undefined
  const list = body?.usageBreakdownList
  if (!Array.isArray(list) || list.length === 0) {
    throw new Error('GetUsageLimits 响应缺少 usageBreakdownList（响应结构可能已变化）')
  }

  const windows: QuotaWindow[] = []
  // 1) 套餐 CREDIT 额度
  for (const entry of list) {
    if (String(entry.resourceType ?? '').toUpperCase() !== 'CREDIT') continue
    const used = firstNum(entry.currentUsageWithPrecision, entry.currentUsage)
    const limit = firstNum(entry.usageLimitWithPrecision, entry.usageLimit)
    if (limit === undefined || limit <= 0) continue
    if (used === undefined || used < 0) throw new Error('Kiro 套餐额度缺少有效使用量')
    const reset = epochToIso(entry.nextDateReset) ?? epochToIso(body?.nextDateReset)
    windows.push({
      kind: 'monthly',
      label: `${String(body?.subscriptionInfo?.subscriptionTitle ?? 'Kiro').trim()} 套餐额度`,
      usedPercent: clampPercent((used / limit) * 100),
      ...(reset ? { resetsAt: reset } : {}),
      // 月度周期按名义 30 天估计，供前端画匀速基准线
      periodMs: 30 * 86_400_000,
    })
    break
  }

  // 2) 活动赠送额度（每个 ACTIVE bonus 一个窗口，按过期时间升序）
  const bonusWindows: QuotaWindow[] = []
  for (const entry of list) {
    for (const b of entry.bonuses ?? []) {
      if (String(b.status ?? '').toUpperCase() !== 'ACTIVE') continue
      const used = firstNum(b.currentUsage)
      const limit = firstNum(b.usageLimit)
      if (limit === undefined || limit <= 0) continue
      if (used === undefined || used < 0) throw new Error('Kiro 活动赠送额度缺少有效使用量')
      const name = String(b.displayName ?? b.bonusCode ?? '活动赠送')
      const expires = epochToIso(b.expiresAt)
      bonusWindows.push({
        kind: 'period',
        label: `活动赠送 · ${name}`,
        usedPercent: clampPercent((used / limit) * 100),
        ...(expires ? { resetsAt: expires } : {}),
      })
    }
  }
  bonusWindows.sort((a, b) => {
    const ax = a.resetsAt ? Date.parse(a.resetsAt) : Infinity
    const bx = b.resetsAt ? Date.parse(b.resetsAt) : Infinity
    return ax - bx
  })
  windows.push(...bonusWindows)

  if (windows.length === 0) {
    throw new Error('GetUsageLimits 未返回任何可展示的额度窗口')
  }

  return {
    platform: 'kiro',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows,
  }
}

interface UsageFetchResult {
  resp: unknown
}

async function fetchUsageLimits(
  bearer: string,
  profileArn: string,
  fetchImpl: typeof fetch,
): Promise<UsageFetchResult> {
  const res = await fetchImpl(kiroUsageEndpoint(), {
    method: 'POST',
    headers: {
      'content-type': 'application/x-amz-json-1.0',
      'x-amz-target': KIRO_USAGE_TARGET,
      accept: 'application/json',
      authorization: `Bearer ${bearer}`,
    },
    body: JSON.stringify({
      origin: 'KIRO_CLI',
      profileArn,
      resourceType: 'CREDIT',
      isEmailRequired: true,
    }),
  })
  if (res.status === 401 || res.status === 403) {
    const err = new Error(`AUTH:${res.status}`)
    err.name = 'KiroAuth'
    throw err
  }
  if (!res.ok) {
    const text = await res.text().catch(() => '')
    throw new Error(`Kiro GetUsageLimits HTTP ${res.status}${text ? `：${text.slice(0, 200)}` : ''}`)
  }
  return { resp: await res.json() }
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let resp: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      resp = fixtureData['usageLimits'] ?? fixtureData
    } else if (!hasKiroCredential()) {
      throw new Error(
        '缺少 Kiro 凭据：注入 refresh_token（npm run kiro:token -- \'<sqlite 导出的 JSON>\'）' +
          `，或设置凭据文件 ${process.env['KIRO_TOKEN_FILE'] ?? '~/.config/quotahive/kiro-token.json'}`,
      )
    } else {
      const authErrors: string[] = []
      const profileArn = kiroProfileArn()
      if (!profileArn) throw new Error('Kiro 凭据缺少 profile_arn')

      try {
        const token = await getKiroAccessToken(ctx.fetch)
        if (!token) throw new Error('无法取得 access_token')
        ;({ resp } = await fetchUsageLimits(token, profileArn, ctx.fetch))
      } catch (err) {
        if (!(err instanceof Error && err.name === 'KiroAuth')) throw err
        const status = err.message.slice(5)
        authErrors.push(`access_token → HTTP ${status}`)
        // 强制续期后重试一次
        try {
          const next = await refreshKiroToken(ctx.fetch)
          if (!next) throw new Error('续期未返回 access_token')
          ;({ resp } = await fetchUsageLimits(next, profileArn, ctx.fetch))
        } catch (renewErr) {
          authErrors.push(`续期重试 → ${renewErr instanceof Error ? renewErr.message : String(renewErr)}`)
          throw new Error(`Kiro 凭据不可用（${authErrors.join('；')}）。重新注入：npm run kiro:token -- '<JSON>'`)
        }
      }
    }

    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseKiroUsage(resp, { checkedAt: ctx.checkedAt }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectKiro(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
