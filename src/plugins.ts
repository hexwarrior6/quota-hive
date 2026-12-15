// QuotaHive 插件注册中心：
// 自动扫描 plugins/<id>/（及 PLUGINS_DIR 指定的外置目录），
// 校验 plugin.json manifest，动态加载 index.ts，并统一执行参数校验与采集分发。
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import {
  createProviderContext,
  type AccountConfig,
  type ParamFieldSchema,
  type ParamsSchema,
  type ProviderCollector,
  type ProviderManifest,
  type ProviderMeta,
  type ProviderPlugin,
  type QuotaSnapshot,
  type QuotaWindow,
} from './kit.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const DEFAULT_PLUGINS_DIR = path.join(REPO_ROOT, 'plugins')

const PLUGIN_ID_RE = /^[a-z0-9][a-z0-9-]*$/
const WINDOW_KINDS: readonly string[] = ['session', 'weekly', 'monthly', 'period']
const PARAM_TYPES: readonly string[] = ['string', 'number', 'boolean', 'windows']

export type LoadedPlugin = {
  manifest: ProviderManifest
  meta: ProviderMeta
  plugin: ProviderPlugin
  dir: string
  entryPath: string
}

export type PluginRegistry = {
  /** 重新扫描插件目录并热加载（新增/修改/移除都会生效）。 */
  reload: () => Promise<void>
  /** 列出所有已加载插件的公开元数据（供 /api/providers、PWA、校验使用）。 */
  list: () => ProviderMeta[]
  /** 按 id 获取已加载插件。 */
  get: (id: string) => LoadedPlugin | undefined
  /** 校验单个账号是否满足对应插件的参数约束。 */
  validateAccount: (account: AccountConfig) => void
  /** 执行账号采集并补齐插件元数据（platformName / monogram）。 */
  collect: (
    account: AccountConfig,
    fetchImpl?: typeof fetch,
    unscopedFetchImpl?: typeof fetch,
  ) => Promise<QuotaSnapshot>
  /** 当前扫描目录的最晚 mtime（用于服务端自动感知目录变更）。 */
  dirsSignature: () => string
}

export function resolvePluginDirs(customDirs?: string[]): string[] {
  if (customDirs) return customDirs.map((d) => path.resolve(d))
  const extraRaw = process.env['PLUGINS_DIR'] ?? process.env['QUOTAHIVE_PLUGINS_DIR'] ?? ''
  const extra = extraRaw
    .split(path.delimiter)
    .map((s) => s.trim())
    .filter(Boolean)
    .map((d) => path.resolve(d))
  return [...new Set([DEFAULT_PLUGINS_DIR, ...extra])]
}

function validateWindowsValue(v: unknown, where: string): QuotaWindow[] {
  if (!Array.isArray(v) || v.length === 0) {
    throw new Error(`${where}: 必须是非空数组`)
  }
  return v.map((raw, i) => {
    const w = raw as Record<string, unknown>
    const at = `${where}[${i}]`
    const kind = w['kind']
    if (typeof kind !== 'string' || !WINDOW_KINDS.includes(kind)) {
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
    const win: QuotaWindow = { kind: kind as QuotaWindow['kind'], usedPercent }
    const resetsAt = w['resetsAt']
    if (resetsAt !== undefined) {
      if (
        typeof resetsAt !== 'string' ||
        (Number.isNaN(Date.parse(resetsAt)) && !/^(midnight|\+\d+[hd])$/.test(resetsAt))
      ) {
        throw new Error(`${at}: resetsAt 必须是 ISO 时间或占位 token（"+5h"、"+7d"、"midnight"）`)
      }
      win.resetsAt = resetsAt
    }
    return win
  })
}

function validateParamField(key: string, value: unknown, schema: ParamFieldSchema, where: string): void {
  const at = `${where} params.${key}`
  if (value === undefined) {
    if (schema.required) {
      throw new Error(`${at}: 必填参数缺失${schema.description ? `（${schema.description}）` : ''}`)
    }
    return
  }

  switch (schema.type) {
    case 'string': {
      if (typeof value !== 'string') throw new Error(`${at}: 必须是字符串`)
      if (schema.nonEmpty !== false && value.trim() === '') {
        throw new Error(`${at}: 不能为空字符串`)
      }
      break
    }
    case 'number': {
      if (typeof value !== 'number' || !Number.isFinite(value)) {
        throw new Error(`${at}: 必须是有效数字`)
      }
      if (schema.positive && value <= 0) {
        throw new Error(`${at}: 必须是正数`)
      }
      if (schema.min !== undefined && value < schema.min) {
        throw new Error(`${at}: 不能小于 ${schema.min}`)
      }
      if (schema.max !== undefined && value > schema.max) {
        throw new Error(`${at}: 不能大于 ${schema.max}`)
      }
      break
    }
    case 'boolean': {
      if (typeof value !== 'boolean') throw new Error(`${at}: 必须是布尔值`)
      break
    }
    case 'windows': {
      validateWindowsValue(value, at)
      break
    }
  }
}

export function validateParamsWithSchema(
  params: Record<string, unknown> | undefined,
  schema: ParamsSchema | undefined,
  where: string,
): void {
  if (!schema) return
  const data = params ?? {}
  for (const [key, rule] of Object.entries(schema)) {
    validateParamField(key, data[key], rule, where)
  }
}

export function parsePluginManifest(raw: unknown, dir: string): ProviderManifest {
  const m = raw as Record<string, unknown> | null
  const where = `插件 ${dir}/plugin.json`
  if (!m || typeof m !== 'object') {
    throw new Error(`${where}: 必须是 JSON 对象`)
  }
  const id = m['id']
  if (typeof id !== 'string' || !PLUGIN_ID_RE.test(id)) {
    throw new Error(`${where}: id 必须只包含小写字母、数字与连字符`)
  }
  const name = m['name']
  if (typeof name !== 'string' || name.trim() === '') {
    throw new Error(`${where}: name 必须是非空字符串`)
  }
  const monogram = m['monogram']
  if (typeof monogram !== 'string' || monogram.trim() === '') {
    throw new Error(`${where}: monogram 必须是非空字符串`)
  }

  let entry = 'index.ts'
  if (m['entry'] !== undefined) {
    if (typeof m['entry'] !== 'string' || m['entry'].trim() === '') {
      throw new Error(`${where}: entry 必须是非空相对路径`)
    }
    entry = m['entry']
  }
  const resolvedEntry = path.resolve(dir, entry)
  const rel = path.relative(dir, resolvedEntry)
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new Error(`${where}: entry 不能越出插件目录`)
  }

  let params: ParamsSchema | undefined
  if (m['params'] !== undefined) {
    if (!m['params'] || typeof m['params'] !== 'object' || Array.isArray(m['params'])) {
      throw new Error(`${where}: params 必须是对象`)
    }
    params = {}
    for (const [key, rawRule] of Object.entries(m['params'] as Record<string, unknown>)) {
      if (!rawRule || typeof rawRule !== 'object') {
        throw new Error(`${where}: params.${key} 必须是对象`)
      }
      const r = rawRule as Record<string, unknown>
      if (typeof r['type'] !== 'string' || !PARAM_TYPES.includes(r['type'])) {
        throw new Error(`${where}: params.${key}.type 只能是 ${PARAM_TYPES.join(' / ')}`)
      }
      params[key] = rawRule as ParamFieldSchema
    }
  }

  const manifest: ProviderManifest = {
    id,
    name: name.trim(),
    monogram: monogram.trim(),
    entry,
    ...(typeof m['platform'] === 'string' && m['platform'].trim() ? { platform: m['platform'].trim() } : {}),
    ...(typeof m['description'] === 'string' ? { description: m['description'] } : {}),
    ...(m['credential'] && typeof m['credential'] === 'object'
      ? { credential: m['credential'] as ProviderManifest['credential'] }
      : {}),
    ...(params ? { params } : {}),
  }
  return manifest
}

function extractPlugin(mod: Record<string, unknown>, entryPath: string): ProviderPlugin {
  const candidate = mod['default'] ?? mod['plugin']
  if (typeof candidate === 'function') {
    return { collect: candidate as ProviderCollector }
  }
  if (candidate && typeof candidate === 'object' && typeof (candidate as ProviderPlugin).collect === 'function') {
    return candidate as ProviderPlugin
  }
  if (typeof mod['collect'] === 'function') {
    return { collect: mod['collect'] as ProviderCollector }
  }
  throw new Error(`插件入口 ${entryPath} 必须导出 { collect } 或默认导出 defineProvider({ collect })`)
}

export async function loadPluginFromDir(pluginDir: string): Promise<LoadedPlugin> {
  const manifestPath = path.join(pluginDir, 'plugin.json')
  if (!existsSync(manifestPath)) {
    throw new Error(`插件目录缺少 plugin.json：${pluginDir}`)
  }
  const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as unknown
  const manifest = parsePluginManifest(raw, pluginDir)
  const entryPath = path.resolve(pluginDir, manifest.entry ?? 'index.ts')
  if (!existsSync(entryPath)) {
    throw new Error(`插件 ${manifest.id} 入口文件不存在：${entryPath}`)
  }
  const stat = statSync(entryPath)
  const url = `${pathToFileURL(entryPath).href}?v=${stat.mtimeMs}`
  const mod = (await import(url)) as Record<string, unknown>
  const plugin = extractPlugin(mod, entryPath)

  const meta: ProviderMeta = {
    id: manifest.id,
    name: manifest.name,
    monogram: manifest.monogram,
    platform: manifest.platform ?? manifest.id,
    ...(manifest.description ? { description: manifest.description } : {}),
    ...(manifest.credential ? { credential: manifest.credential } : {}),
    ...(manifest.params ? { params: manifest.params } : {}),
    sourceDir: pluginDir,
  }
  return { manifest, meta, plugin, dir: pluginDir, entryPath }
}

function discoverPluginDirs(roots: string[]): string[] {
  const dirs: string[] = []
  for (const root of roots) {
    if (!existsSync(root)) continue
    const entries = readdirSync(root, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    for (const entry of entries) {
      if (!entry.isDirectory()) continue
      if (entry.name.startsWith('.') || entry.name.startsWith('_')) continue
      const full = path.join(root, entry.name)
      if (existsSync(path.join(full, 'plugin.json'))) {
        dirs.push(full)
      }
    }
  }
  return dirs
}

export function computeDirsSignature(roots: string[]): string {
  const parts: string[] = []
  for (const dir of discoverPluginDirs(roots)) {
    const manifestPath = path.join(dir, 'plugin.json')
    try {
      const mStat = statSync(manifestPath)
      const raw = JSON.parse(readFileSync(manifestPath, 'utf8')) as { entry?: string }
      const entryName = typeof raw.entry === 'string' && raw.entry.trim() ? raw.entry : 'index.ts'
      const entryPath = path.resolve(dir, entryName)
      const eMtime = existsSync(entryPath) ? statSync(entryPath).mtimeMs : 0
      parts.push(`${dir}:${mStat.mtimeMs}:${eMtime}`)
    } catch {
      parts.push(`${dir}:err`)
    }
  }
  return parts.join('|')
}

export async function createPluginRegistry(customDirs?: string[]): Promise<PluginRegistry> {
  const roots = resolvePluginDirs(customDirs)
  const map = new Map<string, LoadedPlugin>()

  async function reload(): Promise<void> {
    const next = new Map<string, LoadedPlugin>()
    for (const dir of discoverPluginDirs(roots)) {
      const loaded = await loadPluginFromDir(dir)
      if (next.has(loaded.manifest.id)) {
        throw new Error(`插件 id 重复："${loaded.manifest.id}"（${dir} 与 ${next.get(loaded.manifest.id)!.dir}）`)
      }
      next.set(loaded.manifest.id, loaded)
    }
    map.clear()
    for (const [k, v] of next) map.set(k, v)
  }

  await reload()

  return {
    reload,
    list: () => [...map.values()].map((p) => p.meta),
    get: (id: string) => map.get(id),
    validateAccount(account: AccountConfig): void {
      const loaded = map.get(account.collector)
      if (!loaded) {
        const available = [...map.keys()].join(' / ') || '无已加载插件'
        throw new Error(`未知 collector "${account.collector}"（可用：${available}）`)
      }
      validateParamsWithSchema(account.params, loaded.manifest.params, `账号 "${account.id}"`)
    },
    async collect(
      account: AccountConfig,
      fetchImpl: typeof fetch = fetch,
      unscopedFetchImpl?: typeof fetch,
    ): Promise<QuotaSnapshot> {
      const loaded = map.get(account.collector)
      if (!loaded) {
        const available = [...map.keys()].join(' / ') || '无已加载插件'
        throw new Error(`未知 collector "${account.collector}"（可用：${available}）`)
      }
      const ctx = createProviderContext(account, loaded.manifest, { fetchImpl, unscopedFetchImpl })
      const snap = await loaded.plugin.collect(account, ctx)
      return {
        ...snap,
        id: account.id,
        label: account.label,
        platform: snap.platform || loaded.meta.platform,
        platformName: snap.platformName ?? loaded.meta.name,
        monogram: snap.monogram ?? loaded.meta.monogram,
      }
    },
    dirsSignature: () => computeDirsSignature(roots),
  }
}
