// 阶段 3 在这里实现（docs/PLAN.md §4.1 / §4.4），当前只留位置：
//
// 1. TTL 缓存：Map<auth_index, { snapshot, expiresAt }>，TTL 5 分钟
//    —— T3 自动检查间隔 ≥5 分钟；上游额度接口（GitHub / 各家）有频控
// 2. single-flight：同一账号的并发查询合并为一个在途 Promise
//    —— T3 以 concurrency 4 并发读账号，同一账号重复查询要合并
// 3. 失败降级已在协议层完成：collector 抛错 / snapshot.status=error → api-call 回 502
//
// 计划接入点：src/server.ts 的 resolveSnapshot 外包一层，接口形如
//   cached(account, fetchFresh: () => Promise<QuotaSnapshot>): Promise<QuotaSnapshot>

export const CACHE_TTL_MS = 5 * 60 * 1000
