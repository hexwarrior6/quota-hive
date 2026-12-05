// 采集分发入口：不再硬编码提供商，完全委托给插件注册中心（src/plugins.ts）。
// 新提供商只需按 plugins/<id>/ 规范放入目录即可自动发现与注册。
import { createPluginRegistry, type PluginRegistry } from '../plugins.js'
import type { AccountConfig, QuotaSnapshot } from '../types.js'

let defaultRegistryPromise: Promise<PluginRegistry> | null = null

export function getDefaultPluginRegistry(): Promise<PluginRegistry> {
  if (!defaultRegistryPromise) {
    defaultRegistryPromise = createPluginRegistry()
  }
  return defaultRegistryPromise
}

export function resetDefaultPluginRegistry(): void {
  defaultRegistryPromise = null
}

export async function collect(account: AccountConfig): Promise<QuotaSnapshot> {
  const registry = await getDefaultPluginRegistry()
  return registry.collect(account)
}
