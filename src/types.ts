// 统一内部模型（与任何客户端无关，App / PWA / CLI 都消费它）

export type WindowKind = 'session' | 'weekly' | 'monthly' | 'period'

export type QuotaWindow = {
  kind: WindowKind
  label?: string // 可选自定义窗口名称，优先于前端默认 kind 标签
  usedPercent: number // 0–100 已用
  resetsAt?: string // ISO 时间，客户端用来显示重置倒计时
  /** 周期长度（毫秒）。固定周期窗口（5h/7d/每日/每月）填写；
   *  前端据此画「匀速消耗基准线」= 已流逝周期占比。一次性额度窗口省略。 */
  periodMs?: number
}

export type QuotaSnapshot = {
  id: string
  label: string
  platform: string
  platformName?: string // 插件展示名（由插件 manifest 注入，供前端免硬编码展示）
  monogram?: string // 前端角标字符（由插件 manifest 注入）
  status: 'ok' | 'error'
  message?: string
  checkedAt: string // ISO
  windows: QuotaWindow[]
  balance?: { value: number; currency: string } // 余额型（无上限百分比）
}

export type AccountConfig = {
  id: string // 账号唯一标识，也是缓存键
  label: string // 显示名
  collector: string // 插件 id（对应 plugins/<id>/plugin.json 的 id）
  /** 凭据所在的【环境变量名】，不含明文。无凭据或本地自管凭据的插件可省略 */
  credentialEnv?: string
  disabled?: boolean
  /** 上游替身：指向"上游会返回的 JSON"（路径相对 config.yaml） */
  fixture?: string
  /** 插件自定义参数（由插件 manifest.params 声明并校验） */
  params?: Record<string, unknown>
}
