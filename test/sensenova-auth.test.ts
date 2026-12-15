import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, it } from 'node:test'
import {
  getSenseNovaAccessToken,
  refreshSenseNovaToken,
  resetSenseNovaAuthCache,
  senseNovaTokenFilePath,
} from '../plugins/sensenova/auth.js'

const ENV_KEYS = ['SENSENOVA_TOKEN_FILE', 'SENSENOVA_REFRESH_TOKEN', 'SENSENOVA_TOKEN_ENDPOINT'] as const

describe('sensenova-auth', () => {
  let dir: string
  const saved = new Map<string, string | undefined>()

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'qh-sensenova-auth-'))
    for (const k of ENV_KEYS) {
      saved.set(k, process.env[k])
      delete process.env[k]
    }
    process.env['SENSENOVA_TOKEN_FILE'] = join(dir, 'token.json')
    process.env['SENSENOVA_TOKEN_ENDPOINT'] = 'https://auth.test/oauth2/token'
    resetSenseNovaAuthCache()
  })

  afterEach(() => {
    for (const k of ENV_KEYS) {
      const v = saved.get(k)
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
    resetSenseNovaAuthCache()
    rmSync(dir, { recursive: true, force: true })
  })

  const tokenResponse = (over: Record<string, unknown> = {}) =>
    new Response(
      JSON.stringify({
        access_token: 'access-new',
        refresh_token: 'refresh-new',
        expires_in: 10800,
        scope: 'openid offline offline_access',
        ...over,
      }),
      { status: 200, headers: { 'content-type': 'application/json' } },
    )

  it('未配置 refresh_token → 返回 null', async () => {
    assert.equal(senseNovaTokenFilePath(), join(dir, 'token.json'))
    assert.equal(await getSenseNovaAccessToken(), null)
  })

  it('文件里有未过期 access_token → 直接复用，不发请求', async () => {
    writeFileSync(
      process.env['SENSENOVA_TOKEN_FILE']!,
      JSON.stringify({ refresh_token: 'r1', access_token: 'cached', expires_at: Date.now() + 3_600_000 }),
    )
    let calls = 0
    const fake = (async () => {
      calls++
      return tokenResponse()
    }) as unknown as typeof fetch
    assert.equal(await getSenseNovaAccessToken(fake), 'cached')
    assert.equal(calls, 0)
  })

  it('access_token 过期 → 续期并原子写回轮换后的 refresh_token（0600）', async () => {
    const file = process.env['SENSENOVA_TOKEN_FILE']!
    writeFileSync(file, JSON.stringify({ refresh_token: 'r1', access_token: 'old', expires_at: Date.now() - 1000 }))

    const seen: Array<Record<string, string>> = []
    const fake = (async (_url: string, init: RequestInit) => {
      const body = new URLSearchParams(String(init.body))
      seen.push(Object.fromEntries(body.entries()))
      return tokenResponse()
    }) as unknown as typeof fetch

    assert.equal(await getSenseNovaAccessToken(fake), 'access-new')
    assert.equal(seen.length, 1)
    assert.equal(seen[0]!['grant_type'], 'refresh_token')
    assert.equal(seen[0]!['client_id'], 'nova')
    assert.equal(seen[0]!['refresh_token'], 'r1')

    const persisted = JSON.parse(readFileSync(file, 'utf8')) as Record<string, unknown>
    assert.equal(persisted['refresh_token'], 'refresh-new')
    assert.equal(persisted['access_token'], 'access-new')
    assert.ok(Number(persisted['expires_at']) > Date.now())
    assert.equal(statSync(file).mode & 0o777, 0o600)
  })

  it('并发调用只刷新一次（single-flight）', async () => {
    writeFileSync(process.env['SENSENOVA_TOKEN_FILE']!, JSON.stringify({ refresh_token: 'r1' }))
    let calls = 0
    const fake = (async () => {
      calls++
      await new Promise((r) => setTimeout(r, 30))
      return tokenResponse()
    }) as unknown as typeof fetch

    const results = await Promise.all([
      getSenseNovaAccessToken(fake),
      getSenseNovaAccessToken(fake),
      refreshSenseNovaToken(fake),
    ])
    assert.deepEqual(results, ['access-new', 'access-new', 'access-new'])
    assert.equal(calls, 1)
  })

  it('文件不存在但设置了 SENSENOVA_REFRESH_TOKEN → 用作种子并写回文件', async () => {
    process.env['SENSENOVA_REFRESH_TOKEN'] = 'seed-token'
    const fake = (async () => tokenResponse()) as unknown as typeof fetch
    assert.equal(await getSenseNovaAccessToken(fake), 'access-new')
    const persisted = JSON.parse(readFileSync(process.env['SENSENOVA_TOKEN_FILE']!, 'utf8')) as Record<string, unknown>
    assert.equal(persisted['refresh_token'], 'refresh-new')
  })

  it('续期失败（invalid_grant）→ 抛出带原因的错误', async () => {
    writeFileSync(process.env['SENSENOVA_TOKEN_FILE']!, JSON.stringify({ refresh_token: 'dead' }))
    const fake = (async () =>
      new Response(JSON.stringify({ error: 'invalid_grant', error_description: 'refresh token expired' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    await assert.rejects(() => refreshSenseNovaToken(fake), /invalid_grant|refresh token expired/)
  })

  it('续期请求自带 AbortSignal 超时保护', async () => {
    writeFileSync(process.env['SENSENOVA_TOKEN_FILE']!, JSON.stringify({ refresh_token: 'r1' }))
    let seenSignal: AbortSignal | undefined
    const fake = (async (_url: string, init: RequestInit) => {
      seenSignal = init.signal ?? undefined
      return tokenResponse()
    }) as unknown as typeof fetch
    await refreshSenseNovaToken(fake)
    assert.ok(seenSignal instanceof AbortSignal)
    assert.equal(seenSignal.aborted, false)
  })

  it('外部重新注入覆盖凭据文件后，无需重启即可感知新 token', async () => {
    const file = process.env['SENSENOVA_TOKEN_FILE']!
    writeFileSync(file, JSON.stringify({ refresh_token: 'dead' }))
    const failFetch = (async () =>
      new Response(JSON.stringify({ error: 'invalid_grant' }), {
        status: 400,
        headers: { 'content-type': 'application/json' },
      })) as unknown as typeof fetch
    await assert.rejects(() => getSenseNovaAccessToken(failFetch), /invalid_grant/)

    // 模拟另一进程通过 npm run sensenova:token 原子替换凭据文件（新 inode / mtime）
    const tmp = join(dir, 'seed.json')
    writeFileSync(
      tmp,
      JSON.stringify({
        refresh_token: 'fresh-r2',
        access_token: 'fresh-access-from-disk',
        expires_at: Date.now() + 3_600_000,
      }),
    )
    const { renameSync } = await import('node:fs')
    renameSync(tmp, file)

    let calls = 0
    const okFetch = (async () => {
      calls++
      return tokenResponse()
    }) as unknown as typeof fetch
    assert.equal(await getSenseNovaAccessToken(okFetch), 'fresh-access-from-disk')
    assert.equal(calls, 0)
  })
})
