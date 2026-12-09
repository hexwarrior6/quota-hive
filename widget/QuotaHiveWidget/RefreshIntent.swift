// 手动刷新：置位强制刷新标记后通知系统重画时间线。

import AppIntents
import WidgetKit

struct RefreshQuotaIntent: AppIntent {
    static var title: LocalizedStringResource = "刷新额度"
    static var description = IntentDescription("立即重新拉取所有账号额度")

    func perform() async throws -> some IntentResult {
        try WidgetSettings.requestRefresh()
        WidgetCenter.shared.reloadTimelines(ofKind: "QuotaHiveQuotaWidget")
        return .result()
    }
}
