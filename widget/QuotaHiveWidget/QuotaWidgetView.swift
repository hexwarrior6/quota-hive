// 小组件视图：沿用 Hex6 VI（墨黑底、暖白字、橙色仅做焦点；剩余量左锚右缩的进度条）。

import SwiftUI
import WidgetKit

// MARK: - 配色（对齐 web 端 tokens.css）

private let ink = Color(red: 8 / 255, green: 11 / 255, blue: 12 / 255)
private let paper = Color(red: 247 / 255, green: 245 / 255, blue: 239 / 255)
private let paperDim = Color(red: 247 / 255, green: 245 / 255, blue: 239 / 255).opacity(0.74)
private let paperFaint = Color(red: 247 / 255, green: 245 / 255, blue: 239 / 255).opacity(0.42)
private let track = Color(red: 247 / 255, green: 245 / 255, blue: 239 / 255).opacity(0.10)
private let accent = Color(red: 255 / 255, green: 106 / 255, blue: 43 / 255)
private let danger = Color(red: 240 / 255, green: 85 / 255, blue: 69 / 255)

// MARK: - 模型便捷扩展

extension QuotaWindow {
    var displayName: String {
        if let label, !label.isEmpty { return label }
        switch kind {
        case "session": return "会话窗口"
        case "weekly": return "周额度"
        case "monthly": return "月额度"
        case "daily": return "每日额度"
        case "period": return "周期窗口"
        default: return kind
        }
    }

    var remainingPercent: Double { max(0, min(100, 100 - usedPercent)) }

    var resetsAtDate: Date? {
        guard let resetsAt else { return nil }
        return parseISO8601(resetsAt)
    }
}

extension QuotaSnapshot {
    /// 最该关注的窗口：当前已用最多的那个
    var primaryWindow: QuotaWindow? {
        windows.max { $0.usedPercent < $1.usedPercent }
    }
}

// MARK: - 主视图

struct QuotaWidgetView: View {
    @Environment(\.widgetFamily) private var family
    let entry: QuotaEntry

    var body: some View {
        content
            .containerBackground(for: .widget) { ink }
            .widgetURL(webURL)
    }

    private var webURL: URL? {
        URL(string: WidgetSettings.serverURL)
    }

    @ViewBuilder
    private var content: some View {
        if let error = entry.error {
            errorView(error)
        } else {
            switch family {
            case .systemSmall: smallView
            case .systemLarge: largeView
            default: mediumView
            }
        }
    }

    // MARK: 头部（品牌 + 刷新按钮 + 更新时间）

    private var header: some View {
        HStack(spacing: 6) {
            Text("QuotaHive")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(paperDim)
            Spacer()
            Button(intent: RefreshQuotaIntent()) {
                Image(systemName: "arrow.clockwise")
                    .font(.system(size: 10, weight: .semibold))
            }
            .buttonStyle(.borderless)
            .foregroundStyle(paperDim)
            .help("立即刷新")
            timestampLabel
        }
    }

    /// 数据实际生成时间 = entry.dataDate ?? entry.date
    private var dataTime: Date { entry.dataDate ?? entry.date }

    /// 回退缓存时用危险色 + 「缓存」字样标注，避免旧数据被当成实时数据。
    @ViewBuilder
    private var timestampLabel: some View {
        if entry.isStale {
            (Text("缓存 ") + Text(dataTime, style: .time))
                .font(.system(size: 9, weight: .semibold))
                .foregroundStyle(danger)
        } else {
            Text(dataTime, style: .time)
                .font(.system(size: 9))
                .foregroundStyle(paperFaint)
        }
    }

    // MARK: 错误 / 未配置

    private func errorView(_ message: String) -> some View {
        VStack(spacing: 6) {
            Text("QuotaHive")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(paperDim)
            Spacer()
            Text(message)
                .font(.system(size: 11))
                .foregroundStyle(paperFaint)
                .multilineTextAlignment(.center)
            Spacer()
        }
        .frame(maxWidth: .infinity)
    }

    // MARK: 小尺寸：聚焦最需要关注的一个窗口

    private var smallView: some View {
        VStack(alignment: .leading, spacing: 5) {
            header
            Spacer(minLength: 2)
            if let snapshot = criticalSnapshot, let window = snapshot.primaryWindow {
                Text(snapshot.label)
                    .font(.system(size: 11))
                    .foregroundStyle(paperDim)
                    .lineLimit(1)
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("\(Int(window.remainingPercent))")
                        .font(.system(size: 34, weight: .semibold))
                        .foregroundStyle(remainingColor(window))
                    Text("%")
                        .font(.system(size: 14, weight: .semibold))
                        .foregroundStyle(paperDim)
                }
                Text(window.displayName)
                    .font(.system(size: 9))
                    .foregroundStyle(paperFaint)
                bar(remaining: window.remainingPercent)
                if let reset = window.resetsAtDate {
                    Text(countdown(to: reset))
                        .font(.system(size: 9))
                        .foregroundStyle(paperFaint)
                        .lineLimit(1)
                }
            } else if let snapshot = criticalSnapshot {
                balanceRow(snapshot)
            } else if let failed = failedCount, failed > 0 {
                // 全部账号失败时也要如实说明，不能显示成"暂无数据"
                Text("\(failed) 个账号获取失败")
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(danger)
                    .lineLimit(2)
            } else {
                Text("暂无账号数据")
                    .font(.system(size: 10))
                    .foregroundStyle(paperFaint)
            }
        }
    }

    // MARK: 中尺寸：账号列表

    private var mediumView: some View {
        VStack(alignment: .leading, spacing: 7) {
            header
            if let snapshots = entry.response?.quotas, !snapshots.isEmpty {
                ForEach(snapshots.prefix(6)) { snapshot in
                    QuotaRow(snapshot: snapshot)
                }
            } else {
                Spacer()
                Text("暂无账号数据")
                    .font(.system(size: 10))
                    .foregroundStyle(paperFaint)
                Spacer()
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: 大尺寸：更完整的列表

    private var largeView: some View {
        VStack(alignment: .leading, spacing: 8) {
            header
            if let snapshots = entry.response?.quotas, !snapshots.isEmpty {
                ForEach(snapshots.prefix(10)) { snapshot in
                    QuotaRow(snapshot: snapshot)
                }
            } else {
                Spacer()
                Text("暂无账号数据")
                    .font(.system(size: 10))
                    .foregroundStyle(paperFaint)
                Spacer()
            }
            Spacer(minLength: 0)
        }
    }

    // MARK: 辅助

    /// 所有账号里"用得最狠"的那个（用于小尺寸聚焦展示）
    private var criticalSnapshot: QuotaSnapshot? {
        entry.response?.quotas
            .filter { $0.status == "ok" }
            .max { ($0.primaryWindow?.usedPercent ?? -1) < ($1.primaryWindow?.usedPercent ?? -1) }
    }

    /// 失败账号数；无数据时为 nil
    private var failedCount: Int? {
        guard let quotas = entry.response?.quotas else { return nil }
        return quotas.filter { $0.status != "ok" }.count
    }

    private func remainingColor(_ window: QuotaWindow) -> Color {
        window.remainingPercent <= 15 ? danger : paper
    }

    /// 剩余量右向收缩的进度条：左锚填充，越用越短
    private func bar(remaining: Double) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                Capsule()
                    .fill(remaining <= 15 ? danger : paper)
                    .frame(width: geo.size.width * CGFloat(remaining) / 100)
            }
        }
        .frame(height: 4)
    }

    private func balanceRow(_ snapshot: QuotaSnapshot) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(snapshot.label)
                .font(.system(size: 11))
                .foregroundStyle(paperDim)
            if let balance = snapshot.balance {
                Text(String(format: "%.2f %@", balance.value, balance.currency))
                    .font(.system(size: 18, weight: .semibold))
            } else {
                Text(snapshot.message ?? "无数据")
                    .font(.system(size: 9))
                    .foregroundStyle(paperFaint)
            }
        }
    }

    private func countdown(to date: Date) -> String {
        let seconds = Int(date.timeIntervalSince(entry.date))
        if seconds <= 0 { return "已到重置时间" }
        let hours = seconds / 3600
        let minutes = (seconds % 3600) / 60
        if hours >= 24 { return "\(hours / 24) 天后重置" }
        if hours > 0 { return "\(hours) 小时 \(minutes) 分后重置" }
        return "\(minutes) 分后重置"
    }
}

// MARK: - 行视图（中/大尺寸）

private struct QuotaRow: View {
    let snapshot: QuotaSnapshot

    /// 账号级失败（凭据失效、上游报错等）要在列表里显式呈现，不能静默丢掉
    private var isError: Bool { snapshot.status != "ok" }

    var body: some View {
        VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(snapshot.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(isError ? paperDim : paper)
                    .lineLimit(1)
                if !isError, let window = snapshot.primaryWindow {
                    Text(window.displayName)
                        .font(.system(size: 9))
                        .foregroundStyle(paperFaint)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                trailing
            }
            if !isError, let window = snapshot.primaryWindow {
                bar(remaining: window.remainingPercent)
            }
        }
    }

    @ViewBuilder
    private var trailing: some View {
        if isError {
            Text(snapshot.message ?? "获取失败")
                .font(.system(size: 9))
                .foregroundStyle(danger)
                .lineLimit(1)
        } else if let window = snapshot.primaryWindow {
            Text("\(Int(window.remainingPercent))%")
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(window.remainingPercent <= 15 ? danger : paper)
        } else if let balance = snapshot.balance {
            Text(String(format: "%.0f %@", balance.value, balance.currency))
                .font(.system(size: 11, weight: .semibold))
                .foregroundStyle(paper)
        } else if let message = snapshot.message {
            Text(message)
                .font(.system(size: 9))
                .foregroundStyle(paperFaint)
                .lineLimit(1)
        }
    }

    private func bar(remaining: Double) -> some View {
        GeometryReader { geo in
            ZStack(alignment: .leading) {
                Capsule().fill(track)
                Capsule()
                    .fill(remaining <= 15 ? danger : paper)
                    .frame(width: geo.size.width * CGFloat(remaining) / 100)
            }
        }
        .frame(height: 4)
    }
}
