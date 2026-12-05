// manual 插件（plugins/manual/index.ts）：静态配置 / 占位额度兜底。
import {
  createProviderContext,
  defineProvider,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
  type QuotaWindow,
} from '../../src/kit.js'

const MANIFEST_META = {
  id: 'manual',
  name: '手动占位',
  monogram: 'M',
  platform: 'manual',
}

function runCollect(account: AccountConfig, ctx: ProviderContext): QuotaSnapshot {
  const staticWindows = account.params?.['staticWindows'] as QuotaWindow[] | undefined
  if (!Array.isArray(staticWindows) || staticWindows.length === 0) {
    throw new Error(`manual collector 需要为账号 "${account.id}" 配置 staticWindows`)
  }
  const windows: QuotaWindow[] = staticWindows.map((w) => ({
    ...w,
    ...(w.resetsAt ? { resetsAt: ctx.resolveResetsAt(w.resetsAt, ctx.now) } : {}),
  }))
  return {
    id: account.id,
    label: account.label,
    platform: account.label,
    platformName: MANIFEST_META.name,
    monogram: MANIFEST_META.monogram,
    status: 'ok',
    checkedAt: ctx.checkedAt,
    windows,
  }
}

export function collectManual(account: AccountConfig): QuotaSnapshot {
  return runCollect(account, createProviderContext(account, MANIFEST_META))
}

export default defineProvider({
  collect: runCollect,
})
