// 统一内部模型（docs/PLAN.md §4.3）

export type WindowKind = 'session' | 'weekly' | 'monthly' | 'period'

export type QuotaWindow = {
  kind: WindowKind
  usedPercent: number // 0–100 已用
  resetsAt?: string // ISO 时间，用作 T3 的重置时间
}

export type QuotaSnapshot = {
  id: string
  label: string
  platform: string
  status: 'ok' | 'error'
  message?: string
  checkedAt: string // ISO
  windows: QuotaWindow[]
  balance?: { value: number; currency: string } // 余额型（无上限百分比），xai 形状装不下
}

export type AccountProvider = 'xai' | 'claude' | 'codex'

export type AccountConfig = {
  id: string // = auth_index，T3 用它调 api-call
  label: string // 显示名，塞进 auth-files 的 email 字段
  provider: AccountProvider
  collector: string // 用哪个上游 adapter
  credentialEnv: string // 凭据所在的【环境变量名】，不含明文
  disabled?: boolean
}
