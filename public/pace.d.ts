// public/pace.js 的类型声明：该文件是浏览器端零构建模块（纯 JS），
// 后端测试/类型检查通过本声明取其类型。

export interface PaceWindowLike {
  /** 周期终点（ISO）。 */
  resetsAt?: string
  /** 周期长度（毫秒）。固定周期窗口填写，一次性额度窗口省略。 */
  periodMs?: number
}

/** 返回匀速消耗基准百分比 0–100；非固定周期窗口或数据缺失时返回 null。 */
export function pacePercent(w: PaceWindowLike | null | undefined, now?: number): number | null
