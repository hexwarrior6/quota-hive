// 七牛云 AI 插件（plugins/qiniu/index.ts）
// 数据源：控制台免费额度接口（与面板"今日剩余"一致）。
// 鉴权：七牛标准 AK/SK 签名（Authorization: Qiniu <AK>:<sign>，HMAC-SHA1 + URL-safe Base64）。
//   实测 portal.qiniu.com 免费额度端点接受该签名 → 用永久 AK/SK，无需 PORTAL_SESSION Cookie、不会过期。
// 免费额度是账号级共享池，不走 /v3/stat/usage 用量统计（实测当天用量该接口恒为 0）。
import { createHmac } from 'node:crypto'
import {
  clampPercent,
  createProviderContext,
  defineProvider,
  num,
  resolveResetsAt,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
} from '../../src/kit.js'

const PORTAL_HOST = 'portal.qiniu.com'
const DEFAULT_CAMPAIGN = '1024-free'
const MANIFEST_META = {
  id: 'qiniu',
  name: '七牛云',
  monogram: '七',
  platform: 'qiniu',
}

function parseIsoTime(raw: string | undefined): string | undefined {
  if (!raw || Number.isNaN(Date.parse(raw))) return undefined
  return new Date(raw).toISOString()
}

export interface QiniuQuotaData {
  verified?: boolean
  limit?: unknown
  used?: unknown
  remaining?: unknown
  reset_at?: string
}

export function parseQiniuQuota(
  quotaResp: unknown,
  opts: { checkedAt: string; now: Date; fallbackLimit?: number },
): Omit<QuotaSnapshot, 'id' | 'label'> {
  const body = (quotaResp ?? null) as { status?: boolean; data?: QiniuQuotaData | null } | null
  if (body?.status !== true || !body.data) {
    throw new Error('七牛云免费额度接口返回失败')
  }
  const data = body.data
  if (data.verified !== true) {
    throw new Error('七牛云免费额度接口未认证（verified=false），请检查 AK/SK 或实名认证状态')
  }

  const apiLimit = num(data.limit)
  const limit = apiLimit && apiLimit > 0 ? apiLimit : num(opts.fallbackLimit)
  const used = num(data.used)
  if (!limit || limit <= 0 || used === undefined) {
    throw new Error('七牛云免费额度响应缺少有效 limit/used')
  }

  const usedPercent = clampPercent((used / limit) * 100)
  const resetsAt = parseIsoTime(data.reset_at) ?? resolveResetsAt('midnight', opts.now)

  return {
    platform: 'qiniu',
    status: 'ok',
    checkedAt: opts.checkedAt,
    windows: [{ kind: 'period', label: 'Conatus 免费额度', usedPercent, resetsAt, periodMs: 86_400_000 }],
  }
}

// 生成七牛管理凭证：GET 无 body 的签名串 = METHOD + " " + path + "\nHost: " + host + "\n\n"
function qiniuAuthHeader(accessKey: string, secretKey: string, path: string, host: string): string {
  const signString = `GET ${path}\nHost: ${host}\n\n`
  const hmac = createHmac('sha1', secretKey)
  hmac.update(signString)
  const encodedSign = hmac.digest().toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  return `Qiniu ${accessKey}:${encodedSign}`
}

async function quotaGet(
  campaign: string,
  accessKey: string,
  secretKey: string,
  fetchImpl: typeof fetch,
): Promise<unknown> {
  const url = `https://${PORTAL_HOST}/api/proxy/ai-inference/inapi/v1/free-model-campaigns/${encodeURIComponent(campaign)}/quota`
  const path = new URL(url).pathname
  const res = await fetchImpl(url, {
    headers: {
      accept: 'application/json',
      authorization: qiniuAuthHeader(accessKey, secretKey, path, PORTAL_HOST),
    },
  })
  if (res.status === 401 || res.status === 403) {
    throw new Error(
      `七牛云免费额度接口鉴权被拒（HTTP ${res.status}）。请检查 config.yaml 的 accessKey（AK）与环境变量 ` +
        'QINIU_SECRET_KEY（SK）是否正确、密钥是否已启用且未吊销。',
    )
  }
  if (!res.ok) {
    throw new Error(`七牛云免费额度接口 HTTP ${res.status}`)
  }
  return res.json()
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    const campaign = str(account.params?.['campaign']) || DEFAULT_CAMPAIGN
    const fallbackLimit = num(account.params?.['dailyTokenLimit'])

    let quotaResp: unknown
    const fixtureData = ctx.readFixture<Record<string, unknown>>()
    if (fixtureData) {
      quotaResp = fixtureData['quota'] ?? fixtureData
    } else {
      // AK 优先读环境变量；params.accessKey 仅作回退。
      const accessKey = process.env['QINIU_ACCESS_KEY'] ?? str(account.params?.['accessKey'])
      if (!accessKey) {
        throw new Error(
          '缺少七牛 AccessKey：请设置环境变量 QINIU_ACCESS_KEY（portal.qiniu.com/developer/user/key 可查）',
        )
      }
      const secretKey = ctx.requireEnv('七牛 SecretKey（portal.qiniu.com/developer/user/key 可查）')
      quotaResp = await quotaGet(campaign, accessKey, secretKey, ctx.fetch)
    }

    return {
      id: account.id,
      label: account.label,
      platformName: MANIFEST_META.name,
      monogram: MANIFEST_META.monogram,
      ...parseQiniuQuota(quotaResp, {
        checkedAt: ctx.checkedAt,
        now: ctx.now,
        fallbackLimit,
      }),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export async function collectQiniu(account: AccountConfig, fetchImpl: typeof fetch = fetch): Promise<QuotaSnapshot> {
  return runCollect(account, createProviderContext(account, MANIFEST_META, { fetchImpl }))
}

export default defineProvider({
  collect: runCollect,
})
