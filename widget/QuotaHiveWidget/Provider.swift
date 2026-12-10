// 小组件数据源：定时（约 15 分钟一档）拉取 /api/quotas，失败时回退到缓存。

import Foundation
import WidgetKit

struct QuotaEntry: TimelineEntry {
    let date: Date
    let display: DisplayOptions
    let response: QuotasResponse?
    let error: String?
    /// 本批账号中最早的采集时间；nil 表示无账号数据。
    let dataDate: Date?
    /// true = 本次拉取失败，展示的是缓存的旧数据
    let isStale: Bool
}

struct Provider<Intent: QuotaDisplayIntent>: AppIntentTimelineProvider {
    let isResetSchedule: Bool

    /// 占位/预览用示例数据
    static var sample: QuotasResponse {
        let now = Date.now
        let checkedAt = now.ISO8601Format()
        return QuotasResponse(
            quotas: [
                QuotaSnapshot(
                    id: "sample", label: "示例账号", platform: "sample",
                    platformName: "示例服务", monogram: "Q", status: "ok", message: nil,
                    checkedAt: checkedAt, windows: [
                        QuotaWindow(kind: "session", label: "5小时额度", usedPercent: 68,
                                    resetsAt: now.addingTimeInterval(84 * 60).ISO8601Format(),
                                    periodMs: 5 * 3_600_000),
                        QuotaWindow(kind: "weekly", label: "周额度", usedPercent: 24,
                                    resetsAt: now.addingTimeInterval(3 * 86_400).ISO8601Format(),
                                    periodMs: 7 * 86_400_000),
                    ], balance: nil
                ),
                QuotaSnapshot(
                    id: "sample-subscription", label: "示例订阅", platform: "sample",
                    platformName: "示例服务", monogram: "Q", status: "ok", message: nil,
                    checkedAt: checkedAt, windows: [
                        QuotaWindow(kind: "subscription", label: "订阅额度", usedPercent: 42,
                                    resetsAt: now.addingTimeInterval(2 * 86_400).ISO8601Format(),
                                    periodMs: 7 * 86_400_000),
                        QuotaWindow(kind: "free", label: "免费额度", usedPercent: 18,
                                    resetsAt: now.addingTimeInterval(2 * 86_400).ISO8601Format(),
                                    periodMs: 7 * 86_400_000),
                    ], balance: nil
                ),
            ],
            generatedAt: checkedAt
        )
    }

    func placeholder(in context: Context) -> QuotaEntry {
        QuotaEntry(date: .now, display: DisplayOptions(), response: Self.sample,
                   error: nil, dataDate: .now, isStale: false)
    }

    func snapshot(for configuration: Intent, in context: Context) async -> QuotaEntry {
        if context.isPreview { return placeholder(in: context) }
        return await load(display: configuration.displayOptions)
    }

    func timeline(for configuration: Intent, in context: Context) async -> Timeline<QuotaEntry> {
        let display = configuration.displayOptions
        let entry = await load(display: display)
        // 拉取失败时缩短重试间隔，尽快自动恢复。
        let next = entry.date.addingTimeInterval(entry.error == nil ? 15 * 60 : 5 * 60)
        let resets = entry.response?.quotas.flatMap { account in
            account.windows.compactMap(\.resetsAtDate)
        } ?? []
        var updateDates = Set(resets.filter { $0 > entry.date && $0 < next })
        let showsCountdown = display.showsCountdown(inSchedule: isResetSchedule)
        if showsCountdown, resets.contains(where: { $0 > entry.date }) {
            // 额外更新剩余时长的文字，继续使用同一份额度快照。
            for minutes in [5, 10] {
                let date = entry.date.addingTimeInterval(TimeInterval(minutes * 60))
                if date < next { updateDates.insert(date) }
            }
        }
        let updates = updateDates.sorted().map { date in
            QuotaEntry(date: date, display: display, response: entry.response, error: entry.error,
                       dataDate: entry.dataDate, isStale: entry.isStale)
        }
        return Timeline(entries: [entry] + updates, policy: .after(next))
    }

    private func load(display: DisplayOptions) async -> QuotaEntry {
        let configuration: WidgetSettings.Configuration
        do {
            configuration = try WidgetSettings.loadConfiguration()
            try configuration.validate()
        } catch {
            return QuotaEntry(date: .now, display: display, response: nil, error: error.localizedDescription, dataDate: nil, isStale: false)
        }

        let result: QuotaEntry
        do {
            let response = try await QuotaService().fetch(configuration: configuration, cacheResult: true)
            result = QuotaEntry(
                date: .now, display: display, response: response, error: nil,
                dataDate: response.checkedDate, isStale: false
            )
        } catch {
            let cached = QuotaService.cached(for: configuration)
            result = QuotaEntry(
                date: .now, display: display, response: cached, error: error.localizedDescription,
                dataDate: cached?.checkedDate, isStale: cached != nil
            )
        }

        guard (try? WidgetSettings.loadConfiguration()) == configuration else {
            return QuotaEntry(date: .now, display: display, response: nil, error: "连接设置已更新，等待自动刷新", dataDate: nil, isStale: false)
        }
        return result
    }
}
