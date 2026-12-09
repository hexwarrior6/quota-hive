// GitHub Copilot 插件（plugins/copilot/index.ts）
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
} from '../../src/kit.js'

const COPILOT_USER_URL = 'https://api.github.com/copilot_internal/user'
const MANIFEST_META = {
  id: 'copilot',
  name: 'GitHub Copilot',
  monogram: 'GH',
  platform: 'github-copilot',
}

export function parseCopilotUser(
  payload: unknown,
  checkedAt: string,
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const root = (payload ?? null) as Record<string, unknown> | null
  const snapshots = root?.['quota_snapshots'] as Record<string, unknown> | undefined
  const premium = snapshots?.['premium_interactions'] as Record<string, unknown> | undefined
  if (!premium) {
    return {
      platform: 'github-copilot',
      status: 'error',
      message: '上游响应缺少 quota_snapshots.premium_interactions',
      checkedAt,
      windows: [],
    }
  }

  let usedPercent: number
  if (premium['unlimited'] === true) {
    usedPercent = 0
  } else {
    const entitlement = num(premium['entitlement'])
    const remaining = num(premium['remaining'])
    const percentRemaining =
      num(premium['percent_remaining']) ??
      num(premium['quota_remaining']) ??
      (entitlement !== undefined && entitlement > 0 && remaining !== undefined && remaining >= 0
        ? (remaining / entitlement) * 100
        : undefined)
    if (percentRemaining === undefined || !Number.isFinite(percentRemaining)) {
      return {
        platform: 'github-copilot',
        status: 'error',
        message: 'premium_interactions 缺少可用的额度字段（percent_remaining / quota_remaining / entitlement+remaining）',
        checkedAt,
        windows: [],
      }
    }
    usedPercent = clampPercent(100 - percentRemaining)
  }

  const resetRaw = str(root?.['quota_reset_date_utc']) ?? str(premium['quota_reset_date'])
  const resetsAt =
    resetRaw !== undefined && !Number.isNaN(Date.parse(resetRaw))
      ? new Date(resetRaw).toISOString()
      : undefined

  return {
    platform: 'github-copilot',
    status: 'ok',
    checkedAt,
    windows: [{ kind: 'monthly', usedPercent, resetsAt, periodMs: 30 * 86_400_000 }],
  }
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let payload = ctx.readFixture()
    if (!payload) {
      const token = ctx.requireEnv('GitHub Copilot 的 gho_ OAuth token，gh auth login 产生')
      const res = await ctx.fetch(COPILOT_USER_URL, {
        headers: {
          authorization: `token ${token}`,
          'user-agent': 'QuotaHive',
          accept: 'application/vnd.github+json',
        },
      })
      if (res.status === 401 || res.status === 403) {
        throw new Error(
          `GitHub 拒绝了凭据（HTTP ${res.status}）：需要 gh auth login 产生的 gho_ OAuth token（普通 PAT 或过期 token 会 403）`,
        )
      }
      if (!res.ok) {
        throw new Error(`GitHub copilot_internal/user HTTP ${res.status}`)
      }
      payload = await res.json()
    }
    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseCopilotUser(payload, ctx.checkedAt),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectCopilot(
  account: AccountConfig,
  fetchImpl: typeof fetch = fetch,
): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
