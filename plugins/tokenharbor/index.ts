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

const ALLOWANCE_URL = 'https://tokenharbor.ai/api/cli/free-tier'
const WINDOW_DURATION_MS = 7 * 86_400_000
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
  opts: { checkedAt: string; includeFreeAllowance?: boolean },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const ft = (freeTierResp ?? null) as Record<string, unknown> | null
  if (typeof ft?.['on_plan'] !== 'boolean' || num(ft['used_pct']) === undefined) {
    throw new Error('Token Harbor 额度响应格式无效')
  }

  const resetsAt = parseIsoTime(str(ft['reset_at'])) ?? parseIsoTime(str(ft['period_ends_at']))
  const startedAt = parseIsoTime(str(ft['period_started_at']))
  const reportedDuration = resetsAt && startedAt ? Date.parse(resetsAt) - Date.parse(startedAt) : 0
  // Pass 与免费额度共享同一个窗口，购买、升级或续费后的新起点由上游返回。
  const sharedWindow = resetsAt
    ? { resetsAt, periodMs: reportedDuration > 0 ? reportedDuration : WINDOW_DURATION_MS }
    : {}
  const windows: QuotaWindow[] = []

  const planUsedPct = num(ft['plan_used_pct'])
  if (ft['on_plan'] === true && planUsedPct !== undefined) {
    windows.push({
      kind: 'weekly',
      label: '订阅周额度',
      usedPercent: clampPercent(planUsedPct),
      ...sharedWindow,
    })
  }

  const includeFreeAllowance = opts.includeFreeAllowance !== false
  const freeUsedPct = num(ft['used_pct'])
  if (includeFreeAllowance && freeUsedPct !== undefined) {
    windows.push({
      kind: 'period',
      label: '免费模型额度',
      usedPercent: clampPercent(freeUsedPct),
      ...sharedWindow,
    })
  }

  if (windows.length === 0) {
    throw new Error('Token Harbor 没有可展示的额度窗口')
  }

  return {
    platform: 'tokenharbor',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows,
  }
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    let payload: unknown = fixtureData?.['freeTier'] ?? fixtureData
    if (!fixtureData) {
      const key = ctx.requireEnv('Token Harbor 控制台的 API Key')
      const res = await ctx.fetch(ALLOWANCE_URL, {
        headers: { authorization: `Bearer ${key}`, accept: 'application/json' },
      })
      if (res.status === 401) {
        throw new Error('Token Harbor API Key 无效或已撤销（HTTP 401）')
      }
      if (res.status === 403) {
        throw new Error('Token Harbor 拒绝查询额度（HTTP 403），请检查账号邮箱是否已验证')
      }
      if (!res.ok) {
        throw new Error(`Token Harbor 额度查询 HTTP ${res.status}`)
      }
      payload = await res.json()
    }

    const includeFreeAllowance = account.params?.['includeFreeAllowance'] !== false
    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseTokenHarborResponse(payload, {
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
