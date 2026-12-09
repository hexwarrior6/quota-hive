// 小组件数据源：定时（约 15 分钟一档）拉取 /api/quotas，失败时回退到缓存。

import Foundation
import WidgetKit

struct QuotaEntry: TimelineEntry {
    let date: Date
    let response: QuotasResponse?
    let error: String?
    /// 本批账号中最早的采集时间；nil 表示无账号数据。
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
            let force = WidgetSettings.consumeRefreshRequest()
            let entry = await load(force: force)
            // 拉取失败（展示缓存）时缩短重试间隔，尽快自动恢复
            let interval = entry.error == nil ? 15.0 : 5.0
            let next = Calendar.current.date(byAdding: .minute, value: Int(interval), to: entry.date)
                ?? entry.date.addingTimeInterval(interval * 60)
            completion(Timeline(entries: [entry], policy: .after(next)))
        }
    }

    private func load(force: Bool) async -> QuotaEntry {
        let configuration: WidgetSettings.Configuration
        do {
            configuration = try WidgetSettings.loadConfiguration()
            try configuration.validate()
        } catch {
            return QuotaEntry(date: .now, response: nil, error: error.localizedDescription, dataDate: nil, isStale: false)
        }

        let result: QuotaEntry
        do {
            let response = try await QuotaService().fetch(configuration: configuration, refresh: force, cacheResult: true)
            result = QuotaEntry(
                date: .now, response: response, error: nil,
                dataDate: response.checkedDate, isStale: false
            )
        } catch {
            let cached = QuotaService.cached(for: configuration)
            result = QuotaEntry(
                date: .now, response: cached, error: error.localizedDescription,
                dataDate: cached?.checkedDate, isStale: cached != nil
            )
        }

        guard (try? WidgetSettings.loadConfiguration()) == configuration else {
            return QuotaEntry(date: .now, response: nil, error: "连接设置已更新，请刷新", dataDate: nil, isStale: false)
        }
        return result
    }
}
