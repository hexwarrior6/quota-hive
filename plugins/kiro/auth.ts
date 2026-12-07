// Kiro（AWS CodeWhisperer / Amazon Q Developer）凭据自动续期（2026-12 实测可用）。
//
// 背景：kiro-cli / Kiro IDE 登录后把一份 SocialToken 存在本地 sqlite
//   （Windows: %LOCALAPPDATA%\Kiro-Cli\data.sqlite3 的 auth_kv 表，key=kirocli:social:token）。
// access_token TTL 约 1 小时，但 refresh_token 可长期复用且【不轮换】（实测刷新响应
//   返回的 refreshToken 与旧值一致），因此一次性导出整串 JSON 后即可纯 HTTP 自动续期，
//   无需再登录。刷新走 kiro 私有端点，额度查询走 CodeWhisperer 的 GetUsageLimits。
import { chmodSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'

const DEFAULT_REFRESH_ENDPOINT = 'https://prod.us-east-1.auth.desktop.kiro.dev/refreshToken'
const DEFAULT_USAGE_ENDPOINT = 'https://codewhisperer.us-east-1.amazonaws.com/'
const USAGE_TARGET = 'AmazonCodeWhispererService.GetUsageLimits'
// access_token 名义 1h，留 5 分钟余量提前续期
const EXPIRY_SKEW_MS = 5 * 60 * 1000
const DEFAULT_TTL_S = 3600

export interface KiroTokenFile {
  refresh_token: string
  profile_arn: string
  access_token?: string
  expires_at?: string // ISO
  provider?: string
}

let cached: KiroTokenFile | null | undefined
let inflight: Promise<string | null> | null = null

export function kiroTokenFilePath(): string {
  return process.env['KIRO_TOKEN_FILE'] ?? resolve(homedir(), '.config/quotahive/kiro-token.json')
}

function readTokenFile(path: string): KiroTokenFile | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<KiroTokenFile>
    if (typeof raw.refresh_token !== 'string' || raw.refresh_token.length === 0) return null
    if (typeof raw.profile_arn !== 'string' || raw.profile_arn.length === 0) return null
    return {
      refresh_token: raw.refresh_token,
      profile_arn: raw.profile_arn,
      ...(typeof raw.access_token === 'string' ? { access_token: raw.access_token } : {}),
      ...(typeof raw.expires_at === 'string' ? { expires_at: raw.expires_at } : {}),
      ...(typeof raw.provider === 'string' ? { provider: raw.provider } : {}),
    }
  } catch {
    return null
  }
}

function writeTokenFile(path: string, data: KiroTokenFile): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  chmodSync(path, 0o600)
}

function load(): KiroTokenFile | null {
  if (cached !== undefined) return cached
  const fromFile = readTokenFile(kiroTokenFilePath())
  if (fromFile) {
    cached = fromFile
    return cached
  }
  // 兜底：直接从环境变量给整串 JSON（与 sqlite 导出的字段名一致）
  const seed = process.env['KIRO_SOCIAL_TOKEN']
  if (seed && seed.length > 0) {
    try {
      const parsed = readTokenFromString(seed)
      cached = parsed
      return cached
    } catch {
      cached = null
      return null
    }
  }
  cached = null
  return null
}

function readTokenFromString(seed: string): KiroTokenFile | null {
  const raw = JSON.parse(seed) as Partial<KiroTokenFile>
  if (typeof raw.refresh_token !== 'string' || raw.refresh_token.length === 0) return null
  if (typeof raw.profile_arn !== 'string' || raw.profile_arn.length === 0) return null
  return {
    refresh_token: raw.refresh_token,
    profile_arn: raw.profile_arn,
    ...(typeof raw.access_token === 'string' ? { access_token: raw.access_token } : {}),
    ...(typeof raw.expires_at === 'string' ? { expires_at: raw.expires_at } : {}),
    ...(typeof raw.provider === 'string' ? { provider: raw.provider } : {}),
  }
}

function freshAccessToken(t: KiroTokenFile | null): string | null {
  if (!t?.access_token || !t.expires_at) return null
  const exp = Date.parse(t.expires_at)
  if (Number.isNaN(exp)) return null
  return exp - Date.now() > EXPIRY_SKEW_MS ? t.access_token : null
}

async function doRefresh(fetchImpl: typeof fetch): Promise<string | null> {
  const current = load()
  if (!current) return null

  const endpoint = process.env['KIRO_REFRESH_ENDPOINT'] ?? DEFAULT_REFRESH_ENDPOINT
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refreshToken: current.refresh_token }),
  })
  const text = await res.text()
  let body: Record<string, unknown> | null = null
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    body = null
  }

  const accessToken = typeof body?.['accessToken'] === 'string' ? body['accessToken'] : null
  if (!res.ok || !accessToken) {
    const detail = typeof text === 'string' && text.length > 0 ? text.slice(0, 200) : '响应为空'
    throw new Error(`Kiro refresh_token 续期失败（HTTP ${res.status}）：${detail}`)
  }

  const expiresIn = Number(body?.['expiresIn'])
  // 实测 refreshToken 不轮换；若上游开始轮换则采用新值
  const rotated = typeof body?.['refreshToken'] === 'string' ? body['refreshToken'] : ''
  const next: KiroTokenFile = {
    refresh_token: rotated.length > 0 ? rotated : current.refresh_token,
    profile_arn:
      typeof body?.['profileArn'] === 'string' ? body['profileArn'] : current.profile_arn,
    access_token: accessToken,
    expires_at: new Date(
      Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : DEFAULT_TTL_S) * 1000,
    ).toISOString(),
    ...(current.provider ? { provider: current.provider } : {}),
  }
  cached = next
  try {
    writeTokenFile(kiroTokenFilePath(), next)
  } catch (err) {
    console.warn(
      `[kiro-auth] access_token 已更新但写入 ${kiroTokenFilePath()} 失败：` +
        `${err instanceof Error ? err.message : String(err)}；不影响本次采集`,
    )
  }
  return accessToken
}

/** 强制续期一次（single-flight）；没有配置凭据时返回 null。 */
export function refreshKiroToken(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!inflight) {
    inflight = doRefresh(fetchImpl).finally(() => {
      inflight = null
    })
  }
  return inflight
}

/** 取可用 access_token：未过期直接返回，过期则续期；未配置返回 null。 */
export async function getKiroAccessToken(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const valid = freshAccessToken(load())
  if (valid) return valid
  return refreshKiroToken(fetchImpl)
}

/** 当前凭据的 profile ARN（供 GetUsageLimits 使用）。 */
export function kiroProfileArn(): string | null {
  return load()?.profile_arn ?? null
}

export function hasKiroCredential(): boolean {
  return load() !== null
}

export function kiroUsageEndpoint(): string {
  return process.env['KIRO_USAGE_ENDPOINT'] ?? DEFAULT_USAGE_ENDPOINT
}

export const KIRO_USAGE_TARGET = USAGE_TARGET

/** 测试用：清空模块内缓存。 */
export function resetKiroAuthCache(): void {
  cached = undefined
  inflight = null
}

/** 测试用：注入 token 路径覆盖。 */
export function setKiroTokenFileForTest(path: string | null): void {
  if (path === null) {
    delete process.env['KIRO_TOKEN_FILE']
  } else {
    process.env['KIRO_TOKEN_FILE'] = path
  }
  resetKiroAuthCache()
}
