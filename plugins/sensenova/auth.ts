// 商汤控制台 OIDC 凭据自动续期（2026-12 实测可用）。
//
// 背景：控制台 JWT（access_token）TTL 约 3 小时，且控制台自己不保存 refresh_token。
// 但 /oauth2/token 的授权码响应其实带 refresh_token（scope 含 offline_access），
// 只是控制台前端丢弃了。一次性从浏览器登录流程里截获 refresh_token 后，
// 就能纯 HTTP 每 3 小时换新，无需再开浏览器。
import { chmodSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { dirname, resolve } from 'node:path'

const DEFAULT_ENDPOINT = 'https://platform.sensenova.cn/oauth2/token'
const CLIENT_ID = 'nova'
const EXPIRY_SKEW_MS = 5 * 60 * 1000
const REFRESH_TIMEOUT_MS = 15_000

export interface SenseNovaTokenFile {
  refresh_token: string
  access_token?: string
  expires_at?: number
  obtained_at?: number
  scope?: string
}

let cached: SenseNovaTokenFile | null | undefined
let cachedPath: string | null = null
let cachedDiskSig: string | null = null
let inflight: Promise<string | null> | null = null

export function senseNovaTokenFilePath(): string {
  return process.env['SENSENOVA_TOKEN_FILE'] ?? resolve(homedir(), '.config/quotahive/sensenova-token.json')
}

function fileSignature(path: string): string | null {
  try {
    const st = statSync(path, { bigint: true })
    return `${st.ino}:${st.mtimeNs}:${st.size}`
  } catch {
    return null
  }
}

function readTokenFile(path: string): SenseNovaTokenFile | null {
  try {
    const raw = JSON.parse(readFileSync(path, 'utf8')) as Partial<SenseNovaTokenFile>
    if (typeof raw.refresh_token !== 'string' || raw.refresh_token.length === 0) return null
    return {
      refresh_token: raw.refresh_token,
      ...(typeof raw.access_token === 'string' ? { access_token: raw.access_token } : {}),
      ...(typeof raw.expires_at === 'number' ? { expires_at: raw.expires_at } : {}),
      ...(typeof raw.obtained_at === 'number' ? { obtained_at: raw.obtained_at } : {}),
      ...(typeof raw.scope === 'string' ? { scope: raw.scope } : {}),
    }
  } catch {
    return null
  }
}

function writeTokenFile(path: string, data: SenseNovaTokenFile): void {
  mkdirSync(dirname(path), { recursive: true })
  const tmp = `${path}.${process.pid}.tmp`
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, { mode: 0o600 })
  renameSync(tmp, path)
  chmodSync(path, 0o600)
}

function load(): SenseNovaTokenFile | null {
  const path = senseNovaTokenFilePath()
  const sig = fileSignature(path)
  if (cached !== undefined && cachedPath === path && cachedDiskSig === sig) return cached

  cachedPath = path
  cachedDiskSig = sig
  const fromFile = sig !== null ? readTokenFile(path) : null
  if (fromFile) {
    cached = fromFile
    return cached
  }
  const seed = process.env['SENSENOVA_REFRESH_TOKEN']
  cached = seed && seed.length > 0 ? { refresh_token: seed } : null
  return cached
}

function freshAccessToken(t: SenseNovaTokenFile | null): string | null {
  if (!t?.access_token || !t.expires_at) return null
  return t.expires_at - Date.now() > EXPIRY_SKEW_MS ? t.access_token : null
}

async function doRefresh(fetchImpl: typeof fetch): Promise<string | null> {
  const current = load()
  if (!current) return null

  const endpoint = process.env['SENSENOVA_TOKEN_ENDPOINT'] ?? DEFAULT_ENDPOINT
  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: CLIENT_ID,
      refresh_token: current.refresh_token,
    }),
    signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
  })
  const text = await res.text()
  let body: Record<string, unknown> | null = null
  try {
    body = JSON.parse(text) as Record<string, unknown>
  } catch {
    body = null
  }

  const accessToken = typeof body?.['access_token'] === 'string' ? body['access_token'] : null
  if (!res.ok || !accessToken) {
    const detail =
      (typeof body?.['error_description'] === 'string' && body['error_description']) ||
      (typeof body?.['error'] === 'string' && body['error']) ||
      text.slice(0, 200) ||
      '响应为空'
    throw new Error(`商汤 refresh_token 续期失败（HTTP ${res.status}）：${detail}`)
  }

  const expiresIn = Number(body?.['expires_in'])
  const rotated = typeof body?.['refresh_token'] === 'string' ? body['refresh_token'] : ''
  const next: SenseNovaTokenFile = {
    refresh_token: rotated.length > 0 ? rotated : current.refresh_token,
    access_token: accessToken,
    expires_at: Date.now() + (Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : 10_800) * 1000,
    obtained_at: Date.now(),
    ...(typeof body?.['scope'] === 'string' ? { scope: body['scope'] } : {}),
  }
  cached = next
  const tokenPath = senseNovaTokenFilePath()
  try {
    writeTokenFile(tokenPath, next)
    cachedPath = tokenPath
    cachedDiskSig = fileSignature(tokenPath)
  } catch (err) {
    console.warn(
      `[sensenova-auth] refresh_token 已轮换但写入 ${tokenPath} 失败：` +
        `${err instanceof Error ? err.message : String(err)}；重启后需重新注入`,
    )
  }
  return accessToken
}

/** 强制续期一次（single-flight）；没有配置 refresh_token 时返回 null。 */
export function refreshSenseNovaToken(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  if (!inflight) {
    inflight = doRefresh(fetchImpl).finally(() => {
      inflight = null
    })
  }
  return inflight
}

/** 取可用 access_token：未过期直接返回，过期则续期；未配置返回 null。 */
export async function getSenseNovaAccessToken(fetchImpl: typeof fetch = fetch): Promise<string | null> {
  const valid = freshAccessToken(load())
  if (valid) return valid
  return refreshSenseNovaToken(fetchImpl)
}

export function hasSenseNovaRefreshToken(): boolean {
  return load() !== null
}

/** 测试用：清空模块内缓存。 */
export function resetSenseNovaAuthCache(): void {
  cached = undefined
  cachedPath = null
  cachedDiskSig = null
  inflight = null
}
