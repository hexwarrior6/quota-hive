// 小组件数据源：定时（约 15 分钟一档）拉取 /api/quotas，失败时回退到缓存。

import Foundation
import WidgetKit

struct QuotaEntry: TimelineEntry {
    let date: Date
    let response: QuotasResponse?
    let error: String?
    /// 数据实际生成时间（来自响应的 generatedAt）；nil = 无数据
    let dataDate: Date?
    /// true = 本次拉取失败，展示的是缓存的旧数据
    let isStale: Bool
}

struct Provider: TimelineProvider {
    /// 占位/预览用示例数据
    static let sample = QuotasResponse(
        quotas: [
            QuotaSnapshot(
                id: "sample", label: "示例账号", platform: "sample",
                platformName: nil, monogram: "Q", status: "ok", message: nil,
                checkedAt: "", windows: [
                    QuotaWindow(kind: "session", label: nil, usedPercent: 42, resetsAt: nil, periodMs: nil),
                ], balance: nil
            ),
        ],
        generatedAt: ""
    )

    func placeholder(in context: Context) -> QuotaEntry {
        QuotaEntry(date: .now, response: Self.sample, error: nil, dataDate: .now, isStale: false)
    }

    func getSnapshot(in context: Context, completion: @escaping (QuotaEntry) -> Void) {
        Task {
            completion(await load(force: false))
        }
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<QuotaEntry>) -> Void) {
        Task {
            // 消费刷新按钮置位的强制刷新标记
            let force = WidgetSettings.forceRefresh
            if force { WidgetSettings.forceRefresh = false }
            let entry = await load(force: force)
            // 拉取失败（展示缓存）时缩短重试间隔，尽快自动恢复
            let interval = entry.isStale ? 5.0 : 15.0
            let next = Calendar.current.date(byAdding: .minute, value: Int(interval), to: entry.date)
                ?? entry.date.addingTimeInterval(interval * 60)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func load(force: Bool) async -> QuotaEntry {
        if let problem = WidgetSettings.configProblem {
            return QuotaEntry(date: .now, response: nil, error: problem, dataDate: nil, isStale: false)
        }
        do {
            let response = try await QuotaService().fetch(refresh: force)
            return QuotaEntry(
                date: .now, response: response, error: nil,
                dataDate: response.generatedDate ?? .now, isStale: false
            )
        } catch {
            // 回退缓存时必须标记 isStale，否则旧数据会被当成当前数据展示
            if let cached = QuotaService.cached() {
                return QuotaEntry(
                    date: .now, response: cached, error: nil,
                    dataDate: cached.generatedDate, isStale: true
                )
            }
            return QuotaEntry(
                date: .now, response: nil, error: error.localizedDescription,
                dataDate: nil, isStale: false
            )
        }
    }
}
