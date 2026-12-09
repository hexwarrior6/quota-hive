// 小组件数据源：定时（约 15 分钟一档）拉取 /api/quotas，失败时回退到缓存。

import Foundation
import WidgetKit

struct QuotaEntry: TimelineEntry {
    let date: Date
    let response: QuotasResponse?
    let error: String?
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
        QuotaEntry(date: .now, response: Self.sample, error: nil)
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
            let next = Calendar.current.date(byAdding: .minute, value: 15, to: entry.date)
                ?? entry.date.addingTimeInterval(15 * 60)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func load(force: Bool) async -> QuotaEntry {
        guard WidgetSettings.hasConfig else {
            return QuotaEntry(date: .now, response: nil, error: "未配置")
        }
        do {
            let response = try await QuotaService().fetch(refresh: force)
            return QuotaEntry(date: .now, response: response, error: nil)
        } catch {
            if let cached = QuotaService.cached() {
                return QuotaEntry(date: .now, response: cached, error: nil)
            }
            return QuotaEntry(date: .now, response: nil, error: error.localizedDescription)
        }
    }
}
