// QuotaHive 插件契约（Plugin Kit）：
// 所有外置/内置提供商插件（plugins/<id>/index.ts）只依赖本文件导出的类型与工具函数。
import { readFileSync } from 'node:fs'
import { resolveResetsAt } from './collectors/resetTime.js'
import { errorSnapshot } from './snapshot.js'
import type { AccountConfig, QuotaSnapshot, QuotaWindow, WindowKind } from './types.js'

export type { AccountConfig, QuotaSnapshot, QuotaWindow, WindowKind }
export { resolveResetsAt }

export type ParamFieldType = 'string' | 'number' | 'boolean' | 'windows'

export type ParamFieldSchema = {
  type: ParamFieldType
  required?: boolean
  description?: string
  min?: number
  max?: number
  positive?: boolean
  nonEmpty?: boolean
}

export type ParamsSchema = Record<string, ParamFieldSchema>

export type CredentialSpec = {
  required?: boolean
  envHint?: string
  description?: string
}

export type ProviderManifest = {
  id: string
  name: string
  monogram: string
  platform?: string
  description?: string
  entry?: string
  credential?: CredentialSpec
  params?: ParamsSchema
}

export type ProviderMeta = {
  id: string
  name: string
  monogram: string
  platform: string
  description?: string
  credential?: CredentialSpec
  params?: ParamsSchema
  sourceDir: string
}

export type ProviderContext = {
  fetch: typeof fetch
  /** 不随单账号采集超时信号一同中止的 fetch（用于 refresh_token 轮换等不可半途废弃的状态写操作）。 */
  unscopedFetch: typeof fetch
  now: Date
  checkedAt: string
  /** 若账号配置了 fixture，读取并解析 JSON；否则返回 null。 */
  readFixture: <T = unknown>() => T | null
  /** 读取 account.credentialEnv 指向的环境变量；缺失时抛出明确指引。 */
  requireEnv: (hint?: string) => string
  /** 解析 ISO 时间或 "+5h" / "+7d" / "midnight" 占位 token。 */
  resolveResetsAt: (tokenOrIso: string, now?: Date) => string
  /** 构造标准 error 快照。 */
  errorSnapshot: (err: unknown) => QuotaSnapshot
}

export type ProviderCollector = (
  account: AccountConfig,
  ctx: ProviderContext,
) => Promise<QuotaSnapshot> | QuotaSnapshot

export type ProviderPlugin = {
  collect: ProviderCollector
}

/** 类型辅助：用于 plugins/<id>/index.ts 导出插件实现。 */
export function defineProvider(plugin: ProviderPlugin): ProviderPlugin {
  return plugin
}

export const num = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v) ? v : undefined

export const parseNum = (v: unknown): number | undefined =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v)
      : undefined

export const str = (v: unknown): string | undefined => (typeof v === 'string' ? v : undefined)

export const clampPercent = (v: number): number =>
  Number.isFinite(v) ? Math.min(100, Math.max(0, v)) : 0

export function createProviderContext(
  account: AccountConfig,
  manifest: Pick<ProviderManifest, 'id' | 'name' | 'monogram' | 'platform' | 'credential'>,
  options: { fetchImpl?: typeof fetch; unscopedFetchImpl?: typeof fetch; now?: Date } = {},
): ProviderContext {
  const now = options.now ?? new Date()
  const checkedAt = now.toISOString()
  const fetchImpl = options.fetchImpl ?? fetch
  const unscopedFetchImpl = options.unscopedFetchImpl ?? fetchImpl
  const platform = manifest.platform || manifest.id

  return {
    fetch: fetchImpl,
    unscopedFetch: unscopedFetchImpl,
    now,
    checkedAt,
    readFixture<T = unknown>(): T | null {
      if (!account.fixture) return null
      return JSON.parse(readFileSync(account.fixture, 'utf8')) as T
    },
    requireEnv(hint?: string): string {
      const envName = account.credentialEnv
      const envTip = hint || manifest.credential?.envHint || manifest.credential?.description
      if (!envName) {
        throw new Error(
          `${manifest.id} 插件需要配置 credentialEnv${envTip ? `（${envTip}）` : ''}`,
        )
      }
      const value = process.env[envName]
      if (!value) {
        throw new Error(
          `缺少环境变量 ${envName}${envTip ? `（${envTip}）` : ''}`,
        )
      }
      return value
    },
    resolveResetsAt(tokenOrIso: string, baseNow: Date = now): string {
      return resolveResetsAt(tokenOrIso, baseNow)
    },
    errorSnapshot(err: unknown): QuotaSnapshot {
      return {
        ...errorSnapshot(account, err, checkedAt),
        platform,
        platformName: manifest.name,
        monogram: manifest.monogram,
      }
    },
  }
}
