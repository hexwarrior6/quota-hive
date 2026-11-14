// 重置时间占位 token 解析（manual / qiniu 等 collector 共用）。
// 支持：ISO 时间原样；"+Nh"/"+Nd" 滚动（从 now 起算）；"midnight" 下一个本地零点。
export function resolveResetsAt(value: string, now: Date): string {
  if (value === 'midnight') {
    const next = new Date(now)
    next.setHours(24, 0, 0, 0) // 下一个本地零点（每日零点刷新的配额）
    return next.toISOString()
  }
  const m = /^\+(\d+)([hd])$/.exec(value)
  if (!m) return value // ISO 原样（config 校验已保证合法）
  const ms = Number(m[1]) * (m[2] === 'd' ? 24 : 1) * 60 * 60 * 1000
  return new Date(now.getTime() + ms).toISOString()
}
