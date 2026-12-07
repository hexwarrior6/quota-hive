// 匀速消耗基准（QuotaHive PWA 用）。
// 纯函数、无 DOM 依赖，浏览器与 Node 单测共用。
//
// 一个「固定周期」窗口（5h / 7d / 每日零点 / 每月）带 resetsAt（周期终点）与
// periodMs（周期长度）时，按「匀速消耗」此刻应消耗掉 周期已流逝占比。
// 前端据此在进度条画一根基准竖线：实际已用越线 = 超预期（消耗快于匀速），
// 在线左 = 未达预期（仍有余量）。一次性额度窗口没有 periodMs，返回 null 不画线。

/** 返回基准百分比 0–100；窗口不是固定周期或数据缺失时返回 null。 */
export function pacePercent(w, now = Date.now()) {
  if (!w) return null
  const period = Number(w.periodMs)
  const end = w.resetsAt ? new Date(w.resetsAt).getTime() : NaN
  if (!Number.isFinite(period) || period <= 0 || Number.isNaN(end)) return null
  const pct = ((period - (end - now)) / period) * 100
  if (!Number.isFinite(pct)) return null
  return Math.max(0, Math.min(100, pct))
}
