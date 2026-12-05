// config.yaml 读取与校验（统一账号模型 AccountConfig，完全解耦具体提供商）。
// credentialEnv 只存【环境变量名】；真实凭据只在运行时从 process.env 读，
// 不落仓库、不回显日志。
// 插件参数优先写在 `params:` 块中；为兼容旧写法，顶层自定义字段也会自动并入 `params`。
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { parse } from 'yaml'
import type { PluginRegistry } from './plugins.js'
import type { AccountConfig } from './types.js'

const ENV_NAME_RE = /^[A-Za-z_][A-Za-z0-9_]*$/
const CORE_KEYS = new Set([
  'id',
  'label',
  'collector',
  'credentialEnv',
  'disabled',
  'fixture',
  'params',
])

const DEFAULT_CONFIG_PATH = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../config.yaml',
)

export function resolveConfigPath(configPath: string = DEFAULT_CONFIG_PATH): string {
  return path.resolve(configPath)
}

export function loadAccounts(
  configPath: string = DEFAULT_CONFIG_PATH,
  options: { registry?: PluginRegistry } = {},
): AccountConfig[] {
  const resolved = resolveConfigPath(configPath)
  const doc = parse(readFileSync(resolved, 'utf8')) as { accounts?: unknown }
  if (!Array.isArray(doc?.accounts) || doc.accounts.length === 0) {
    throw new Error('config.yaml: 需要非空的 accounts 数组')
  }

  const accounts: AccountConfig[] = doc.accounts.map((raw, index) => {
    const a = raw as Record<string, unknown>
    const where = `config.yaml accounts[${index}]`
    const account: AccountConfig = {
      id: requireString(a, 'id', where),
      label: requireString(a, 'label', where),
      collector: requireString(a, 'collector', where),
    }

    if (a['credentialEnv'] !== undefined) {
      account.credentialEnv = requireCredentialEnv(a, where)
    }
    if (a['fixture'] !== undefined) {
      // 相对 config.yaml 所在目录解析成绝对路径，collector 与启动目录解耦
      account.fixture = path.resolve(path.dirname(resolved), requireString(a, 'fixture', where))
    }
    if (a['disabled'] !== undefined) {
      account.disabled = requireBoolean(a, 'disabled', where)
    }

    const params: Record<string, unknown> = {}
    for (const [k, v] of Object.entries(a)) {
      if (!CORE_KEYS.has(k) && v !== undefined) {
        params[k] = v
      }
    }
    if (a['params'] !== undefined) {
      if (!a['params'] || typeof a['params'] !== 'object' || Array.isArray(a['params'])) {
        throw new Error(`${where}: params 必须是键值对象`)
      }
      Object.assign(params, a['params'] as Record<string, unknown>)
    }
    if (Object.keys(params).length > 0) {
      account.params = params
    }

    return account
  })

  // id 即缓存键，必须唯一
  const dup = accounts.find((a, i) => accounts.findIndex((b) => b.id === a.id) !== i)
  if (dup) {
    throw new Error(`config.yaml: 账号 id 重复："${dup.id}"（缓存键必须唯一）`)
  }

  if (options.registry) {
    for (const account of accounts) {
      if (!account.disabled) {
        options.registry.validateAccount(account)
      }
    }
  }

  return accounts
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

function requireCredentialEnv(a: Record<string, unknown>, where: string): string {
  const v = requireString(a, 'credentialEnv', where)
  if (!ENV_NAME_RE.test(v)) {
    throw new Error(`${where}: credentialEnv 必须是环境变量【名】（如 QINIU_TOKEN），不要写密钥本身`)
  }
  return v
}
