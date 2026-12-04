// 测试公共件：createApp + fixture 快照
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { createApp } from '../src/server.js'
import type { AccountConfig, QuotaSnapshot } from '../src/types.js'

const FIXTURES_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), 'fixtures')

export function fixture(name: string): QuotaSnapshot {
  return JSON.parse(readFileSync(path.join(FIXTURES_DIR, name), 'utf8')) as QuotaSnapshot
}

const defaultAccounts: AccountConfig[] = [
  { id: 'xai-demo', label: '示例 · 月度额度', collector: 'manual' },
  { id: 'xai-off', label: '示例 · 已停用', collector: 'manual', disabled: true },
]

/** fixture 驱动的 app：resolveSnapshot 直接吐出给定快照（或抛错模拟 collector 失败）。 */
export function makeApp(
  snapshot: QuotaSnapshot | Error,
  accounts: AccountConfig[] = defaultAccounts,
) {
  return createApp({
    accounts,
    resolveSnapshot: async (account) => {
      if (snapshot instanceof Error) throw snapshot
      return { ...snapshot, id: account.id, label: account.label }
    },
  })
}

export async function getQuotas(app: ReturnType<typeof createApp>, query = '') {
  const res = await app.request(`/api/quotas${query}`)
  const body = (await res.json()) as { quotas: QuotaSnapshot[]; generatedAt: string }
  return { res, body }
}
