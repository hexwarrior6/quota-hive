import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import { createApp } from '../src/server.js'
import { fixture, getQuotas, makeApp } from './helpers.js'
import type { AccountConfig, QuotaSnapshot } from '../src/types.js'

describe('GET /api/quotas', () => {
  it('返回启用账号的快照，停用账号不下发', async () => {
    const { res, body } = await getQuotas(makeApp(fixture('snapshot-monthly.json')))
    assert.equal(res.status, 200)
    assert.equal(body.quotas.length, 1)
    assert.equal(body.quotas[0]?.id, 'xai-demo')
    assert.equal(body.quotas[0]?.label, '示例 · 月度额度')
    assert.equal(body.quotas[0]?.status, 'ok')
    assert.ok(body.generatedAt)
  })

  it('collector 失败 → 该账号 status=error，HTTP 仍 200', async () => {
    const { res, body } = await getQuotas(makeApp(new Error('上游 401：凭据失效')))
    assert.equal(res.status, 200)
    assert.equal(body.quotas.length, 1)
    assert.equal(body.quotas[0]?.status, 'error')
    assert.match(body.quotas[0]?.message ?? '', /401/)
  })

  it('?refresh=1 透传给 resolveSnapshot', async () => {
    const seen: Array<boolean | undefined> = []
    const accounts: AccountConfig[] = [{ id: 'a', label: 'a', collector: 'manual' }]
    const snap: QuotaSnapshot = {
      id: 'a',
      label: 'a',
      platform: 'manual',
      status: 'ok',
      checkedAt: '2026-11-15T00:00:00.000Z',
      windows: [],
    }
    const app = createApp({
      accounts,
      resolveSnapshot: async (_account, options) => {
        seen.push(options?.refresh)
        return snap
      },
    })

    await app.request('/api/quotas')
    await app.request('/api/quotas?refresh=1')
    assert.deepEqual(seen, [false, true])
  })

  it('GET /health → { ok: true }', async () => {
    const res = await makeApp(fixture('snapshot-monthly.json')).request('/health')
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), { ok: true })
  })

  it('GET /api/providers 返回已注册插件列表', async () => {
    const app = createApp({
      accounts: [],
      providers: [
        {
          id: 'deepseek',
          name: 'DeepSeek',
          monogram: 'DS',
          platform: 'deepseek',
          sourceDir: '/tmp/plugins/deepseek',
        },
      ],
      resolveSnapshot: async () => fixture('snapshot-monthly.json'),
    })
    const res = await app.request('/api/providers')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { providers: Array<{ id: string; name: string; monogram: string }> }
    assert.equal(body.providers.length, 1)
    assert.equal(body.providers[0]?.id, 'deepseek')
    assert.equal(body.providers[0]?.monogram, 'DS')
  })

  it('POST /api/reload 触发服务端热重载并返回最新数量', async () => {
    let reloaded = 0
    const app = createApp({
      accounts: [],
      onReload: async () => {
        reloaded += 1
        return { accounts: 5, providers: 4 }
      },
      resolveSnapshot: async () => fixture('snapshot-monthly.json'),
    })
    const res = await app.request('/api/reload', { method: 'POST' })
    assert.equal(res.status, 200)
    assert.equal(reloaded, 1)
    assert.deepEqual(await res.json(), { ok: true, accounts: 5, providers: 4 })
  })
})

describe('API_TOKEN 鉴权', () => {
  const app = () =>
    createApp({
      accounts: [{ id: 'a', label: 'a', collector: 'manual' }],
      apiToken: 'secret',
      resolveSnapshot: async (account) => ({
        id: account.id,
        label: account.label,
        platform: 'manual',
        status: 'ok',
        checkedAt: '2026-11-15T00:00:00.000Z',
        windows: [],
      }),
    })

  it('缺少 Authorization → 401', async () => {
    const res = await app().request('/api/quotas')
    assert.equal(res.status, 401)
    assert.deepEqual(await res.json(), { error: 'unauthorized' })
  })

  it('错误 token → 401', async () => {
    const res = await app().request('/api/quotas', {
      headers: { authorization: 'Bearer wrong' },
    })
    assert.equal(res.status, 401)
  })

  it('正确 token → 200', async () => {
    const res = await app().request('/api/quotas', {
      headers: { authorization: 'Bearer secret' },
    })
    assert.equal(res.status, 200)
  })

  it('/health 不需要 token', async () => {
    const res = await app().request('/health')
    assert.equal(res.status, 200)
  })

  it('/api/providers 与 /api/reload 同样受 API_TOKEN 保护', async () => {
    const p1 = await app().request('/api/providers')
    assert.equal(p1.status, 401)
    const r1 = await app().request('/api/reload', { method: 'POST' })
    assert.equal(r1.status, 401)

    const p2 = await app().request('/api/providers', {
      headers: { authorization: 'Bearer secret' },
    })
    assert.equal(p2.status, 200)
  })
})

describe('静态资源', () => {
  it('GET / 返回 PWA 页面', async () => {
    const res = await makeApp(fixture('snapshot-monthly.json')).request('/')
    assert.equal(res.status, 200)
    assert.match(res.headers.get('content-type') ?? '', /text\/html/)
    assert.match(await res.text(), /QuotaHive/)
  })

  it('GET /manifest.webmanifest 返回 manifest', async () => {
    const res = await makeApp(fixture('snapshot-monthly.json')).request('/manifest.webmanifest')
    assert.equal(res.status, 200)
    const body = (await res.json()) as { name: string }
    assert.equal(body.name, 'QuotaHive')
  })

  it('设计系统资源可访问（tokens.css + 得意黑字体）', async () => {
    const app = makeApp(fixture('snapshot-monthly.json'))

    const css = await app.request('/tokens.css')
    assert.equal(css.status, 200)
    assert.match(css.headers.get('content-type') ?? '', /text\/css/)
    assert.match(await css.text(), /--orange:\s*#ff6a2b/i)

    const font = await app.request('/fonts/SmileySans-Oblique.woff2')
    assert.equal(font.status, 200)
    assert.ok(Number(font.headers.get('content-length') ?? 0) > 0)
  })

  it('GET /api/未知路由 不被静态资源吞掉', async () => {
    const res = await makeApp(fixture('snapshot-monthly.json')).request('/api/nope')
    assert.equal(res.status, 404)
  })
})
