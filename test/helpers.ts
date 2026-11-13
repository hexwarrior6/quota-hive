// 测试公共件：createApp + fixture 快照 + api-call 便捷调用
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server.js'
import type { QuotaSnapshot } from '../src/types.js'

export const MANAGEMENT_KEY = 'test-key'

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

export function fixture(name: string): QuotaSnapshot {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')) as QuotaSnapshot
}

/** fixture 驱动的 app：resolveSnapshot 直接吐出给定快照（或抛错模拟 collector 失败）。 */
export function makeApp(snapshot: QuotaSnapshot | Error) {
  const accounts = [
    {
      id: 'xai-demo',
      label: '示例 · 月度额度',
      provider: 'xai' as const,
      collector: 'manual',
      credentialEnv: 'DEMO_TOKEN',
    },
    {
      id: 'xai-off',
      label: '示例 · 已停用',
      provider: 'xai' as const,
      collector: 'manual',
      credentialEnv: 'DEMO_TOKEN',
      disabled: true,
    },
  ]
  return createApp({
    managementKey: MANAGEMENT_KEY,
    accounts,
    resolveSnapshot: async () => {
      if (snapshot instanceof Error) throw snapshot
      return snapshot
    },
  })
}

export function authed(
  app: ReturnType<typeof createApp>,
  method: string,
  url: string,
  body?: unknown,
  key: string = MANAGEMENT_KEY,
) {
  return app.request(url, {
    method,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  })
}

export async function apiCall(
  app: ReturnType<typeof createApp>,
  requestBody: unknown,
  key: string = MANAGEMENT_KEY,
) {
  return authed(app, 'POST', '/v0/management/api-call', requestBody, key)
}

// PLAN §2.5：三种 provider 对应的官方 url（T3 会原样发来，我们只判形状）
export const XAI_URL = 'https://cli-chat-proxy.grok.com/v1/billing?format=credits'
export const CLAUDE_URL = 'https://api.anthropic.com/api/oauth/usage'
export const CODEX_URL = 'https://chatgpt.com/backend-api/wham/usage'
