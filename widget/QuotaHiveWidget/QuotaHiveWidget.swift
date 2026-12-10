import SwiftUI
import WidgetKit

@main
struct QuotaHiveWidgetBundle: WidgetBundle {
    var body: some Widget {
        QuotaFocusWidget()
        QuotaComparisonWidget()
        QuotaResetScheduleWidget()
    }
}

private struct QuotaFocusWidget: Widget {
    var body: some WidgetConfiguration {
        quotaCard(
            "QuotaHiveFocusWidget", intent: FocusConfiguration.self, card: .focus,
            summary: "查看一个额度窗口的剩余量和重置时间。",
            families: [.systemSmall]
        )
    }
}

private struct QuotaComparisonWidget: Widget {
    var body: some WidgetConfiguration {
        quotaCard(
            "QuotaHiveComparisonWidget", intent: ComparisonConfiguration.self, card: .comparison,
            summary: "按尺寸查看一、二或四个渠道，每格最多两项额度。",
            families: [.systemSmall, .systemMedium, .systemLarge]
        )
    }
}

private struct QuotaResetScheduleWidget: Widget {
    var body: some WidgetConfiguration {
        quotaCard(
            "QuotaHiveResetScheduleWidget", intent: DisplayConfiguration.self, card: .schedule,
            summary: "按时间查看即将重置的额度窗口。",
            families: [.systemSmall, .systemMedium]
        )
    }
}

@MainActor
private func quotaCard<Intent: QuotaDisplayIntent>(
    _ kind: String,
    intent: Intent.Type,
    card: WidgetCard,
    summary: LocalizedStringKey,
    families: [WidgetFamily]
) -> some WidgetConfiguration {
    AppIntentConfiguration(
        kind: kind, intent: intent, provider: Provider<Intent>(isResetSchedule: card == .schedule)
    ) { entry in
        QuotaWidgetView(entry: entry, card: card)
    }
    .configurationDisplayName(Text(card.title))
    .description(Text(summary))
    .supportedFamilies(families)
}
