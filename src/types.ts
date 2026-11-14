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
  /** 凭据所在的【环境变量名】，不含明文。manual 等无凭据的 collector 可省略 */
  credentialEnv?: string
  disabled?: boolean
  /** collector: manual —— 静态占位额度（阶段 4/5 换真 collector） */
  staticWindows?: QuotaWindow[]
  /** collector: copilot / qiniu —— 阶段 2/4 的上游替身：指向"上游会返回的 JSON"（路径相对 config.yaml） */
  fixture?: string
  /** collector: qiniu —— 活动每日免费 Token 额度（赠送上限不走 API，需配置；每日零点重置） */
  dailyTokenLimit?: number
  /** collector: qiniu —— 只统计 id/名称含该子串的模型的消耗（可省，省略=全部模型求和） */
  modelFilter?: string
  /** collector: sensenova —— 积分池筛选（匹配 pool_type/id/name 子串，可省，省略=第一个池） */
  poolFilter?: string
}
