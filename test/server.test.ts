import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
  apiCall,
  authed,
  CLAUDE_URL,
  CODEX_URL,
  fixture,
  MANAGEMENT_KEY,
  makeApp,
  XAI_URL,
} from './helpers.js'

const monthly = () => fixture('snapshot-monthly.json')

describe('Bearer 校验（每请求）', () => {
  const app = makeApp(monthly())

  it('无 Authorization → 401', async () => {
    assert.equal((await app.request('/v0/management/auth-files')).status, 401)
  })

  it('management key 错误 → 401', async () => {
    const res = await authed(app, 'GET', '/v0/management/auth-files', undefined, 'wrong-key')
    assert.equal(res.status, 401)
  })

  it('三个端点带正确 key 都放行', async () => {
    assert.equal((await authed(app, 'GET', '/v0/management/auth-files')).status, 200)
    assert.equal((await apiCall(app, { auth_index: 'xai-demo', url: XAI_URL })).status, 200)
    assert.equal((await authed(app, 'POST', '/v0/management/reset-quota', {})).status, 200)
  })
})

describe('GET /v0/management/auth-files', () => {
  it('列出账号（email=label），disabled 账号不下发', async () => {
    const res = await authed(makeApp(monthly()), 'GET', '/v0/management/auth-files')
    assert.equal(res.status, 200)
    const { files } = (await res.json()) as { files: Array<Record<string, unknown>> }
    assert.deepEqual(files, [
      { id: 'xai-demo', auth_index: 'xai-demo', provider: 'xai', email: '示例 · 月度额度' },
    ])
  })
})

describe('POST /v0/management/api-call', () => {
  const xaiRequest = {
    auth_index: 'xai-demo',
    method: 'GET',
    url: XAI_URL,
    header: { Authorization: 'Bearer $TOKEN$' },
  }

  it('成功路径：HTTP 200 + status_code 200 + body 是 JSON 字符串（最关键契约）', async () => {
    const res = await apiCall(makeApp(monthly()), xaiRequest)
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number; body: unknown }
    assert.deepEqual(Object.keys(payload).sort(), ['body', 'status_code'])
    assert.equal(payload.status_code, 200)
    // body 必须是 JSON 字符串（T3 用 fromJsonString 解），不是对象
    assert.equal(typeof payload.body, 'string')
    const parsed = JSON.parse(payload.body as string) as { config: { creditUsagePercent: number } }
    assert.equal(parsed.config.creditUsagePercent, 42.5)
  })

  it('header 里的 $TOKEN$ 占位符被忽略，不影响结果', async () => {
    const res = await apiCall(makeApp(monthly()), {
      auth_index: 'xai-demo',
      url: XAI_URL,
      header: { Authorization: 'Bearer $TOKEN$', 'X-Whatever': 'junk' },
    })
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 200)
  })

  it('未知 auth_index → status_code 502', async () => {
    const res = await apiCall(makeApp(monthly()), { auth_index: 'ghost', url: XAI_URL })
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('disabled 账号 → status_code 502', async () => {
    const res = await apiCall(makeApp(monthly()), { auth_index: 'xai-off', url: XAI_URL })
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('collector 抛错 → HTTP 仍是 200，status_code 502（单账号降级）', async () => {
    const res = await apiCall(makeApp(new Error('上游 401：凭据失效')), xaiRequest)
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number; body: string }
    assert.equal(payload.status_code, 502)
    assert.match(payload.body, /凭据失效/)
  })

  it('快照 status=error → status_code 502', async () => {
    const snapshot = { ...monthly(), status: 'error' as const, message: '上游 500', windows: [] }
    const res = await apiCall(makeApp(snapshot), xaiRequest)
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('claude 形状：探测成功返回 five_hour / seven_day（body 仍是 JSON 字符串）', async () => {
    const res = await apiCall(makeApp(monthly()), { auth_index: 'xai-demo', url: CLAUDE_URL })
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number; body: unknown }
    assert.equal(payload.status_code, 200)
    assert.equal(typeof payload.body, 'string')
    const parsed = JSON.parse(payload.body as string) as { five_hour?: { utilization: number } }
    assert.equal(parsed.five_hour?.utilization, 20)
  })

  it('codex 形状后续阶段实现 → status_code 502', async () => {
    const res = await apiCall(makeApp(monthly()), { auth_index: 'xai-demo', url: CODEX_URL })
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('url 识别不了形状 → status_code 502', async () => {
    const res = await apiCall(makeApp(monthly()), {
      auth_index: 'xai-demo',
      url: 'https://example.com/whatever',
    })
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('余额型快照（无窗口）→ status_code 502', async () => {
    const res = await apiCall(makeApp(fixture('snapshot-balance-only.json')), xaiRequest)
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })

  it('请求体不是合法 JSON → status_code 502', async () => {
    const app = makeApp(monthly())
    const res = await app.request('/v0/management/api-call', {
      method: 'POST',
      headers: { authorization: `Bearer ${MANAGEMENT_KEY}` },
      body: 'not-json',
    })
    assert.equal(res.status, 200)
    const payload = (await res.json()) as { status_code: number }
    assert.equal(payload.status_code, 502)
  })
})

describe('POST /v0/management/reset-quota（空兜底）', () => {
  it('返回 200 + {}', async () => {
    const res = await authed(makeApp(monthly()), 'POST', '/v0/management/reset-quota', {})
    assert.equal(res.status, 200)
    assert.deepEqual(await res.json(), {})
  })
})
