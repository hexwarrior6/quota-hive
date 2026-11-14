// config.yaml 读取与校验（docs/PLAN.md §4.3 AccountConfig）。
// credentialEnv 只存【环境变量名】；真实凭据只在运行时从 process.env 读，
// 不落仓库、不回显日志。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import type { AccountConfig, AccountProvider, QuotaWindow } from './types.js'

const PROVIDERS: readonly AccountProvider[] = ['xai', 'claude', 'codex']
const WINDOW_KINDS: readonly string[] = ['session', 'weekly', 'monthly', 'period']
const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../config.yaml',
)

export function loadAccounts(configPath: string = DEFAULT_CONFIG_PATH): AccountConfig[] {
  const doc = parse(readFileSync(configPath, 'utf8')) as { accounts?: unknown }
  if (!Array.isArray(doc.accounts) || doc.accounts.length === 0) {
    throw new Error('config.yaml: 需要非空的 accounts 数组')
  }
  const accounts: AccountConfig[] = doc.accounts.map((raw, index) => {
    const a = raw as Record<string, unknown>
    const where = `config.yaml accounts[${index}]`
    const account: AccountConfig = {
      id: requireString(a, 'id', where),
      label: requireString(a, 'label', where),
      provider: requireProvider(a, where),
      collector: requireString(a, 'collector', where),
    }
    if (a['credentialEnv'] !== undefined) {
      account.credentialEnv = requireCredentialEnv(a, where)
    }
    if (a['fixture'] !== undefined) {
      // 相对 config.yaml 所在目录解析成绝对路径，collector 与启动目录解耦
      account.fixture = path.resolve(path.dirname(configPath), requireString(a, 'fixture', where))
    }
    if (a['staticWindows'] !== undefined) {
      account.staticWindows = requireStaticWindows(a['staticWindows'], where)
    }
    if (a['dailyTokenLimit'] !== undefined) {
      const v = a['dailyTokenLimit']
      if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
        throw new Error(`${where}: dailyTokenLimit 必须是正数（每日免费 Token 额度）`)
      }
      account.dailyTokenLimit = v
    }
    if (a['modelFilter'] !== undefined) {
      account.modelFilter = requireString(a, 'modelFilter', where)
    }
    if (a['poolFilter'] !== undefined) {
      account.poolFilter = requireString(a, 'poolFilter', where)
    }
    if (a['disabled'] !== undefined) {
      account.disabled = requireBoolean(a, 'disabled', where)
    }
    return account
  })
  // id 即 auth_index 与缓存键，必须唯一
  const dup = accounts.find((a, i) => accounts.findIndex((b) => b.id === a.id) !== i)
  if (dup) {
    throw new Error(`config.yaml: 账号 id 重复："${dup.id}"（auth_index / 缓存键必须唯一）`)
  }
  return accounts
}

export function loadManagementKey(): string {
  const key = process.env.MANAGEMENT_KEY
  if (!key) {
    throw new Error(
      'MANAGEMENT_KEY 未设置：复制 .env.example 为 .env 并填写，或用 shell 环境变量注入',
    )
  }
  return key
}

function requireString(a: Record<string, unknown>, field: string, where: string): string {
  const v = a[field]
  if (typeof v !== 'string' || v.trim() === '') {
    throw new Error(`${where}: ${field} 必须是非空字符串`)
  }
  return v
}

function requireBoolean(a: Record<string, unknown>, field: string, where: string): boolean {
  const v = a[field]
  if (typeof v !== 'boolean') {
    throw new Error(`${where}: ${field} 必须是布尔值`)
  }
  return v
}

function requireProvider(a: Record<string, unknown>, where: string): AccountProvider {
  const v = requireString(a, 'provider', where)
  if (!(PROVIDERS as readonly string[]).includes(v)) {
    throw new Error(`${where}: provider 只能是 ${PROVIDERS.join(' / ')}（antigravity 不使用）`)
  }
  return v as AccountProvider
}

function requireCredentialEnv(a: Record<string, unknown>, where: string): string {
  const v = requireString(a, 'credentialEnv', where)
  if (!ENV_NAME_RE.test(v)) {
    throw new Error(`${where}: credentialEnv 必须是环境变量【名】（如 QINIU_TOKEN），不要写密钥本身`)
  }
  return v
}

function requireStaticWindows(v: unknown, where: string): QuotaWindow[] {
  if (!Array.isArray(v) || v.length === 0) {
    throw new Error(`${where}: staticWindows 必须是非空数组`)
  }
  return v.map((raw, i) => {
    const w = raw as Record<string, unknown>
    const at = `${where} staticWindows[${i}]`
    const kind = requireString(w, 'kind', at)
    if (!WINDOW_KINDS.includes(kind)) {
      throw new Error(`${at}: kind 只能是 ${WINDOW_KINDS.join(' / ')}`)
    }
    const usedPercent = w['usedPercent']
    if (
      typeof usedPercent !== 'number' ||
      !Number.isFinite(usedPercent) ||
      usedPercent < 0 ||
      usedPercent > 100
    ) {
      throw new Error(`${at}: usedPercent 必须是 0–100 的数字`)
    }
    const window: QuotaWindow = { kind: kind as QuotaWindow['kind'], usedPercent }
    const resetsAt = w['resetsAt']
    if (resetsAt !== undefined) {
      // ISO 时间，或占位 token："+Nh"/"+Nd"（滚动）、"midnight"（下一个本地零点）
      if (
        typeof resetsAt !== 'string' ||
        (Number.isNaN(Date.parse(resetsAt)) && !/^(midnight|\+\d+[hd])$/.test(resetsAt))
      ) {
        throw new Error(`${at}: resetsAt 必须是 ISO 时间或占位 token（"+5h"、"+7d"、"midnight"）`)
      }
      window.resetsAt = resetsAt
    }
    return window
  })
}
