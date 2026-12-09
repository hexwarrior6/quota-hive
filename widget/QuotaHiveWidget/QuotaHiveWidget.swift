// 小组件入口：静态配置 + 小/中/大三种尺寸。

import SwiftUI
import WidgetKit

@main
struct QuotaHiveWidgetBundle: WidgetBundle {
    var body: some Widget {
        QuotaHiveQuotaWidget()
    }
}

struct QuotaHiveQuotaWidget: Widget {
    private let kind = "QuotaHiveQuotaWidget"

    var body: some WidgetConfiguration {
        StaticConfiguration(kind: kind, provider: Provider()) { entry in
            QuotaWidgetView(entry: entry)
        }
        .configurationDisplayName("QuotaHive 额度")
        .description("在桌面查看所有账号的额度剩余情况")
        .supportedFamilies([.systemSmall, .systemMedium, .systemLarge])
    }
}
