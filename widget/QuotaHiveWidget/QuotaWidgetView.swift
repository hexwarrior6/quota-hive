// 小组件视图：沿用 Hex6 VI（墨黑底、暖白字、橙色仅做焦点；剩余量左锚右缩的进度条）。

import SwiftUI
import WidgetKit

// MARK: - 配色（对齐 web 端 tokens.css）

private let ink = Color(red: 8 / 255, green: 11 / 255, blue: 12 / 255)
private let paper = Color(red: 247 / 255, green: 245 / 255, blue: 239 / 255)
private let paperDim = paper.opacity(0.74)
private let track = paper.opacity(0.10)
private let separator = paper.opacity(0.20)
private let accent = Color(red: 255 / 255, green: 106 / 255, blue: 43 / 255)
private let danger = Color(red: 240 / 255, green: 85 / 255, blue: 69 / 255)

// MARK: - 品牌标识

/// 品牌徽标：几何取自 web 版 `public/icons/icon.svg` 的 24×24 视图盒，
/// 与网页 masthead 的 brand-mark 一致（暖白六边形轮廓 + 橙色斜线）。
private struct BrandMark: View {
    var size: CGFloat = 12

    /// SVG 的 stroke-width 为 2/24，按显示尺寸等比换算
    private var strokeWidth: CGFloat { size * 2 / 24 }

    var body: some View {
        ZStack {
            BrandHexagonOutline()
                .stroke(paper, style: StrokeStyle(lineWidth: strokeWidth, lineCap: .butt, lineJoin: .miter))
            BrandSlash()
                .stroke(accent, style: StrokeStyle(lineWidth: strokeWidth, lineCap: .butt))
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}

/// 六边形轮廓（底边右侧留缺口）
private struct BrandHexagonOutline: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: 18.24, y: 13.1))
        path.addLine(to: CGPoint(x: 18.24, y: 8.4))
        path.addLine(to: CGPoint(x: 12, y: 4.8))
        path.addLine(to: CGPoint(x: 5.76, y: 8.4))
        path.addLine(to: CGPoint(x: 5.76, y: 15.6))
        path.addLine(to: CGPoint(x: 12, y: 19.2))
        path.addLine(to: CGPoint(x: 13.8, y: 18.16))
        return path.applying(BrandMarkMetrics.transform(in: rect))
    }
}

/// 缺口处的橙色斜线
private struct BrandSlash: Shape {
    func path(in rect: CGRect) -> Path {
        var path = Path()
        path.move(to: CGPoint(x: 11.8, y: 11.8))
        path.addLine(to: CGPoint(x: 17.7, y: 17.7))
        return path.applying(BrandMarkMetrics.transform(in: rect))
    }
}

private enum BrandMarkMetrics {
    /// SVG 的 viewBox 边长
    static let viewBox: CGFloat = 24

    /// 把 SVG 坐标系等比映射并居中到绘制区域
    static func transform(in rect: CGRect) -> CGAffineTransform {
        let scale = min(rect.width, rect.height) / viewBox
        return CGAffineTransform(
            translationX: rect.minX + (rect.width - viewBox * scale) / 2,
            y: rect.minY + (rect.height - viewBox * scale) / 2
        ).scaledBy(x: scale, y: scale)
    }
}

// MARK: - 主视图

enum WidgetCard {
    case focus, comparison, schedule

    var title: LocalizedStringKey {
        switch self {
        case .focus: "额度聚焦"
        case .comparison: "额度对比"
        case .schedule: "重置日程"
        }
    }
}

struct QuotaWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: QuotaEntry
    let card: WidgetCard

    private var isSchedule: Bool { card == .schedule }
    private var isComparison: Bool { card == .comparison }
    private var isCompactComparison: Bool { isComparison && family == .systemSmall }

    private var channelCount: Int {
        switch family {
        case .systemLarge: 4
        case .systemMedium: 2
        default: 1
        }
    }

    var body: some View {
        let quadrants = isComparison ? QuotaWidgetContent(entry: entry).channelGroups(count: channelCount) : []
        let showsPace = quadrants.contains { quadrant in
            quadrant.rows.contains { $0.window?.expectedUsedPercent(at: entry.date) != nil }
        }
        VStack(alignment: .leading, spacing: 6) {
            header(showsPace: showsPace)
            content(quadrants: quadrants)
            if isSchedule && family == .systemSmall { Spacer(minLength: 0) }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .containerBackground(for: .widget) { ink }
        .widgetURL(WidgetSettings.dashboardLink)
    }

    private func header(showsPace: Bool) -> some View {
        VStack(alignment: .trailing, spacing: 2) {
            HStack(spacing: 5) {
                BrandMark()
                Text(card.title)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(paper)
                    .fixedSize()
                    .accessibilityAddTraits(.isHeader)
                Spacer(minLength: 4)
                if showsPace && !isCompactComparison {
                    paceLegend
                        .padding(.trailing, 4)
                }
                if entry.isStale {
                    Text("缓存")
                        .font(.system(size: 9))
                        .foregroundStyle(danger)
                        .fixedSize()
                        .help(entry.error ?? "")
                }
                if let date = entry.dataDate {
                    let time = resetClock(date, from: date)
                    Text(verbatim: time)
                        .font(.system(size: 9, design: .monospaced))
                        .foregroundStyle(paperDim)
                        .fixedSize()
                        .accessibilityLabel("本卡数据采集时间 \(time)")
                        .help("本卡最早采集于 \(date.formatted())")
                }
            }
            if showsPace && isCompactComparison {
                paceLegend
            }
        }
    }

    private var paceLegend: some View {
        HStack(spacing: 4) {
            Capsule().fill(accent).frame(width: 2, height: 7)
                .accessibilityHidden(true)
            Text("基准")
                .help("匀速消耗基准")
        }
        .font(.system(size: 9))
        .foregroundStyle(paperDim)
        .fixedSize()
    }

    @ViewBuilder
    private func content(quadrants: [QuotaQuadrant]) -> some View {
        if let error = entry.error, entry.response == nil {
            emptyState(error)
        } else if isComparison {
            if let first = quadrants.first, quadrants.count == 1 {
                quadrantView(first)
            } else {
                quotaGrid(quadrants)
            }
        } else {
            let data = QuotaWidgetContent(entry: entry)
            if isSchedule {
                let events = data.resetEvents()
                if let next = events.first {
                    resetSchedule(next: next, later: events.dropFirst().prefix(2))
                } else {
                    emptyState("暂无即将重置的额度")
                }
            } else if let focused = data.focusRow(in: data.rows()) {
                focus(focused.row, heading: focused.heading)
            } else {
                emptyState("没有符合条件的额度，可右键编辑小组件")
            }
        }
    }

    private func focus(_ row: QuotaRowData, heading: String?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                Text(row.account.label)
                    .font(.system(size: 12, weight: .medium, design: .rounded))
                    .foregroundStyle(paper)
                    .lineLimit(1)
                Spacer(minLength: 0)
                if heading == "建议先用" {
                    Text("建议先用").font(.system(size: 9)).foregroundStyle(accent)
                }
            }
            .help(entry.error ?? "")
            switch row.item {
            case .window(let item):
                Text(item.window.displayName)
                    .font(.system(size: 10))
                    .foregroundStyle(paperDim)
                    .lineLimit(1)
                HStack(alignment: .center, spacing: 6) {
                    VStack(alignment: .leading, spacing: 1) {
                        Text("剩余")
                            .font(.system(size: 9))
                            .foregroundStyle(paperDim)
                        Text(percentage(item.window.remainingPercent))
                            .font(.system(size: 25, weight: .medium, design: .monospaced))
                            .lineLimit(1)
                            .minimumScaleFactor(0.76)
                            .foregroundStyle(remainingColor(item.window))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    quotaRing(item.window)
                }
                .padding(.top, 3)
                ResetDetails(reset: row.reset, entry: entry)
                    .padding(.top, 7)
            case .balance(let balance):
                Text(balanceLabel(balance))
                    .font(.system(size: 22, weight: .medium, design: .monospaced))
                    .foregroundStyle(paper)
                    .minimumScaleFactor(0.7)
                    .lineLimit(1)
            case .status(let message):
                Text(message)
                    .font(.system(size: 10))
                    .foregroundStyle(row.account.status == "ok" ? paperDim : danger)
                    .lineLimit(3)
            }
        }
    }

    private func resetSchedule(next: QuotaResetEvent, later: ArraySlice<QuotaResetEvent>) -> some View {
        Group {
            if family == .systemSmall || later.isEmpty {
                resetHero(next)
            } else {
                QuadrantLayout(gap: 22) {
                    resetHero(next)
                        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    VStack(alignment: .leading, spacing: 7) {
                        Text("随后")
                            .font(.system(size: 9))
                            .foregroundStyle(paperDim)
                        ForEach(later) { event in
                            VStack(alignment: .leading, spacing: 1) {
                                Text(verbatim: resetScheduleTime(event, includesDay: false))
                                    .font(.system(size: 10, design: .monospaced))
                                    .foregroundStyle(paper)
                                    .lineLimit(1)
                                Text(event.channel)
                                    .font(.system(size: 10, weight: .medium))
                                    .foregroundStyle(paper)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.85)
                                Text(event.windows.joined(separator: " + "))
                                    .font(.system(size: 9))
                                    .foregroundStyle(paperDim)
                                    .lineLimit(2)
                            }
                            .help("\(event.channel) · \(event.windows.joined(separator: " + "))")
                        }
                    }
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                }
                .overlay {
                    Rectangle().fill(separator).frame(width: 1)
                        .accessibilityHidden(true)
                }
            }
        }
    }

    private func resetHero(_ event: QuotaResetEvent) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            resetHeroTime(event)
            VStack(alignment: .leading, spacing: 3) {
                Text(event.channel)
                    .font(.system(size: 12, weight: .medium, design: .rounded))
                    .foregroundStyle(paper)
                    .lineLimit(1)
                    .minimumScaleFactor(0.85)
                Text(event.windows.joined(separator: " + "))
                    .font(.system(size: 10))
                    .foregroundStyle(paperDim)
                    .lineLimit(2)
            }
        }
        .padding(.top, 3)
    }

    private func resetHeroTime(_ event: QuotaResetEvent) -> some View {
        let date = event.id.date
        let showsTime = entry.display.showResetTime
        let splitsTime = showsTime && entry.display.showCountdown
        let countdown = resetCountdown(to: date, from: entry.date)
        return HStack(alignment: .firstTextBaseline, spacing: 6) {
            if splitsTime {
                Label {
                    Text(verbatim: countdown)
                } icon: {
                    Image(systemName: "hourglass")
                }
                .font(.system(size: 10, design: .monospaced))
                .foregroundStyle(paperDim)
                Spacer(minLength: 6)
            }
            VStack(alignment: splitsTime ? .trailing : .leading, spacing: 2) {
                Text(verbatim: showsTime ? resetClock(date, from: date) : countdown)
                    .font(.system(size: 17, weight: .medium, design: .monospaced))
                    .foregroundStyle(paper)
                if showsTime {
                    Text(verbatim: resetDay(date))
                        .font(.system(size: 10, design: .monospaced))
                        .foregroundStyle(paperDim)
                }
            }
        }
        .lineLimit(1)
        .minimumScaleFactor(0.8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(splitsTime
            ? "下一次重置：\(resetScheduleTime(event))，剩余 \(countdown)"
            : "下一次重置：\(resetScheduleTime(event))")
    }

    private func resetScheduleTime(_ event: QuotaResetEvent, includesDay: Bool = true) -> String {
        if entry.display.showResetTime { return resetClock(event.id.date, from: entry.date, includesDay: includesDay) }
        return resetCountdown(to: event.id.date, from: entry.date)
    }

    private func quotaRing(_ window: QuotaWindow) -> some View {
        ZStack {
            Circle().strokeBorder(track, lineWidth: 5)
            Circle()
                .trim(from: 0, to: window.remainingPercent / 100)
                .stroke(remainingColor(window), style: StrokeStyle(lineWidth: 5, lineCap: .round))
                .padding(2.5)
                .rotationEffect(.degrees(-90))
        }
        .frame(width: 46, height: 46)
        .accessibilityHidden(true)
    }

    private func quotaGrid(_ quadrants: [QuotaQuadrant]) -> some View {
        QuadrantLayout(gap: 16) {
            ForEach(Array(quadrants.enumerated()), id: \.offset) { _, quadrant in
                quadrantView(quadrant)
            }
        }
        .overlay {
            Rectangle().fill(separator).frame(width: 1)
                .accessibilityHidden(true)
        }
        .overlay {
            if quadrants.count == 4 {
                Rectangle().fill(separator).frame(height: 1)
                    .accessibilityHidden(true)
            }
        }
    }

    private func quadrantView(_ quadrant: QuotaQuadrant) -> some View {
        VStack(alignment: .leading, spacing: isCompactComparison ? 4 : family == .systemLarge ? 10 : 6) {
            if let account = quadrant.rows.first?.account {
                accountHeader(account)
                ForEach(quadrant.rows) { row in
                    quadrantRow(row)
                }
            } else if let message = quadrant.message {
                Text(message)
                    .font(.system(size: 10))
                    .foregroundStyle(paperDim)
            }
        }
        .padding(.vertical, family == .systemLarge ? 7 : 0)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
    }

    private func accountHeader(_ account: QuotaSnapshot) -> some View {
        let checked = parseISO8601(account.checkedAt)
        return HStack(spacing: 5) {
            Text(account.label)
                .font(.system(size: 12, weight: .medium, design: .rounded))
                .foregroundStyle(paper)
            if account.status != "ok" {
                Text("异常")
                    .font(.system(size: 9))
                    .foregroundStyle(danger)
                    .fixedSize()
            }
        }
        .lineLimit(1)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isHeader)
        .help(checked.map { "采集于 \($0.formatted())" } ?? "")
    }

    @ViewBuilder
    private func quadrantRow(_ row: QuotaRowData) -> some View {
        switch row.item {
        case .window(let item):
            let window = item.window
            let expected = window.expectedUsedPercent(at: entry.date)
            VStack(alignment: .leading, spacing: 2) {
                HStack(alignment: .firstTextBaseline, spacing: 3) {
                    Text(window.displayName)
                        .foregroundStyle(paperDim)
                        .lineLimit(1)
                        .minimumScaleFactor(0.85)
                        .help(window.displayName)
                    Spacer(minLength: 2)
                    Text(percentage(window.remainingPercent))
                        .font(.system(size: 11, design: .monospaced))
                        .foregroundStyle(remainingColor(window))
                        .fixedSize()
                        .accessibilityLabel("剩余 \(percentage(window.remainingPercent))")
                }
                .font(.system(size: 10))
                .accessibilityElement(children: .combine)
                quotaBar(window, expectedUsed: expected)
                    .help(expected.map { "匀速基准已用 \(percentage($0))" } ?? "")
                ResetDetails(reset: row.reset, entry: entry)
            }
        case .balance(let balance):
            Text(balanceLabel(balance))
                .font(.system(size: 13, design: .monospaced))
                .foregroundStyle(paper)
                .lineLimit(1)
        case .status(let message):
            Text(message)
                .font(.system(size: 10))
                .foregroundStyle(row.account.status == "ok" ? paperDim : danger)
                .lineLimit(2)
        }
    }

    private func quotaBar(_ window: QuotaWindow, expectedUsed: Double?) -> some View {
        ZStack {
            ZStack {
                Capsule().fill(track)
                QuotaBarFill(fraction: window.remainingPercent / 100)
                    .fill(remainingColor(window))
            }
            .frame(height: 5)
            if let expectedUsed {
                let fraction = 1 - expectedUsed / 100
                QuotaBarMarker(fraction: fraction, lineWidth: 5)
                    .fill(ink)
                QuotaBarMarker(fraction: fraction, lineWidth: 2.5)
                    .fill(accent)
            }
        }
        .frame(maxWidth: .infinity)
        // 为基准线保留固定高度，让每行的重置信息对齐。
        .frame(height: 13)
        .accessibilityHidden(true)
    }

    private func emptyState(_ message: String) -> some View {
        Text(message)
            .font(.system(size: 11))
            .foregroundStyle(paperDim)
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
    }

    private func remainingColor(_ window: QuotaWindow) -> Color {
        window.remainingPercent <= 15 ? danger : paper
    }
}

private struct QuadrantLayout: Layout {
    let gap: CGFloat

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? 300
        let idealHeight: CGFloat = subviews.count > 2 ? 272 : 112
        let height = proposal.height ?? idealHeight
        return CGSize(width: width.isFinite ? width : 300, height: height.isFinite ? height : idealHeight)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        let width = max(0, (bounds.width - gap) / 2)
        let height = subviews.count > 2 ? max(0, (bounds.height - gap) / 2) : bounds.height
        let cell = ProposedViewSize(width: width, height: height)
        for (index, subview) in subviews.enumerated() {
            let x = bounds.minX + CGFloat(index % 2) * (width + gap)
            let y = bounds.minY + CGFloat(index / 2) * (height + gap)
            subview.place(at: CGPoint(x: x, y: y), anchor: .topLeading, proposal: cell)
        }
    }
}

// 进度条按已经分配的绘制区域画路径，不参与父视图的尺寸测量。
private struct QuotaBarFill: Shape {
    let fraction: Double

    func path(in rect: CGRect) -> Path {
        guard rect.width.isFinite, rect.height.isFinite, fraction > 0 else { return Path() }
        return Capsule().path(in: CGRect(
            x: rect.minX, y: rect.minY, width: rect.width * fraction, height: rect.height
        ))
    }
}

private struct QuotaBarMarker: Shape {
    let fraction: Double
    let lineWidth: CGFloat

    func path(in rect: CGRect) -> Path {
        guard rect.width.isFinite, rect.height.isFinite else { return Path() }
        let width = min(lineWidth, rect.width)
        let margin = min(2.5, rect.width / 2)
        let center = rect.minX + margin + (rect.width - 2 * margin) * fraction
        return Capsule().path(in: CGRect(
            x: center - width / 2, y: rect.minY, width: width, height: rect.height
        ))
    }
}

private struct ResetDetails: View {
    let reset: Date?
    let entry: QuotaEntry

    @ViewBuilder
    var body: some View {
        let showTime = entry.display.showResetTime
        let showCountdown = entry.display.showCountdown
        if showTime || showCountdown {
            // 使用时间线上的静态文字，避免桌面渲染动态计时文字时出现空白。
            let countdown = showCountdown ? reset.map { resetCountdown(to: $0, from: entry.date) } : nil
            let clock = showTime ? reset.map { resetClock($0, from: entry.date) } : nil
            let summary = [countdown, clock].compactMap { $0 }.joined(separator: "，")
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                Image(systemName: "clock")
                    .font(.system(size: 8))
                    .accessibilityHidden(true)
                if let countdown, let clock {
                    Text(verbatim: countdown).fixedSize()
                    Spacer(minLength: 6)
                    Text(verbatim: clock)
                        .foregroundStyle(paper)
                } else {
                    Text(verbatim: summary.isEmpty ? "—" : summary)
                }
            }
            .font(.system(size: 9))
            .foregroundStyle(paperDim)
            .monospacedDigit()
            .lineLimit(1)
            .minimumScaleFactor(0.8)
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(summary.isEmpty ? "重置时间待定" : "重置：\(summary)")
            .help(reset.map { "重置于 \($0.formatted())" } ?? "重置时间未提供")
        }
    }
}

private func percentage(_ value: Double) -> String { "\(Int(value.rounded()))%" }

private func balanceLabel(_ balance: QuotaBalance) -> String {
    "\(balance.value.formatted(.number.precision(.fractionLength(0...2)))) \(balance.currency)"
}
