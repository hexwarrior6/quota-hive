import Foundation

struct QuotaWidgetContent {
    let entry: QuotaEntry

    func rows() -> [QuotaRowData] {
        rows(matching: entry.display)
    }

    func channelGroups(count: Int) -> [QuotaQuadrant] {
        let selections = entry.display.quadrantChannels
        let accounts = entry.response?.quotas ?? []
        let fullGroups = Dictionary(grouping: rows(matching: DisplayOptions()), by: \.account.id)
        // 同一套渠道位置供三个尺寸使用。隐藏的手选渠道也占用位置。
        let fixed: [QuotaQuadrant?] = (0..<max(count, selections.count)).map { index in
            guard selections.indices.contains(index), let channel = selections[index] else { return nil }
            if channel.id == WidgetDisplayItem.automatic.id { return nil }
            if channel.id == WidgetDisplayItem.empty.id { return QuotaQuadrant(rows: []) }

            let legacyWindow = channel.selectionID(prefix: WidgetDisplayItem.windowPrefix)
            let accountID = channel.selectionID(prefix: WidgetDisplayItem.accountPrefix)
                ?? accounts.first { legacyWindow?.hasPrefix($0.widgetWindowPrefix) == true }?.id
            guard let accountID, let rows = fullGroups[accountID] else {
                return QuotaQuadrant(rows: [], message: "渠道暂不可用")
            }
            return QuotaQuadrant(rows: Array(rows.prefix(2)))
        }
        var placedAccounts = Set(fixed.compactMap { $0?.rows.first?.account.id })
        let defaults = rows()
        return fixed.prefix(count).map { quadrant in
            if let quadrant { return quadrant }
            guard let row = defaults.first(where: { !placedAccounts.contains($0.account.id) }) else {
                return QuotaQuadrant(rows: [], message: "未配置")
            }
            placedAccounts.insert(row.account.id)
            return QuotaQuadrant(rows: Array((fullGroups[row.account.id] ?? []).prefix(2)))
        }
    }

    private func rows(matching display: DisplayOptions) -> [QuotaRowData] {
        let accountIDs = Set(display.accountIDs)
        let windowIDs = Set(display.windowIDs)
        let combined = display.includesEntireAccount
        let showsEverything = accountIDs.isEmpty && windowIDs.isEmpty
        return (entry.response?.quotas ?? []).flatMap { account -> [QuotaRowData] in
            if !combined, !accountIDs.isEmpty, !accountIDs.contains(account.id) { return [] }

            let showsWholeAccount = combined
                ? showsEverything || accountIDs.contains(account.id)
                : windowIDs.isEmpty

            if account.status != "ok" {
                return showsWholeAccount || windowIDs.contains(where: { $0.hasPrefix(account.widgetWindowPrefix) })
                    ? [QuotaRowData(account: account, item: .status(account.message ?? "获取失败"))] : []
            }

            var items = account.widgetWindows
                .filter { showsWholeAccount || windowIDs.contains($0.id) }
                .map { QuotaRowData(account: account, item: .window($0)) }

            if showsWholeAccount {
                if let balance = account.balance {
                    items.append(QuotaRowData(account: account, item: .balance(balance)))
                } else if items.isEmpty {
                    items.append(QuotaRowData(account: account, item: .status(account.message ?? "暂无额度数据")))
                }
            }
            return items
        }
    }

    func upcoming(_ rows: [QuotaRowData]) -> [QuotaRowData] {
        rows.compactMap { row -> (Date, QuotaRowData)? in
            guard let reset = row.reset, reset > entry.date else { return nil }
            return (reset, row)
        }
        .sorted { $0.0 < $1.0 }
        .map(\.1)
    }

    func resetEvents() -> [QuotaResetEvent] {
        let events: [(QuotaResetEvent.ID, QuotaRowData)] = rows().compactMap { row in
            guard let reset = row.reset, reset > entry.date else { return nil }
            return (QuotaResetEvent.ID(account: row.account.id, date: reset), row)
        }
        return Dictionary(grouping: events, by: \.0).compactMap { id, rows in
            guard let first = rows.first?.1 else { return nil }
            let names = rows.compactMap { $0.1.window?.displayName }
            var seen = Set<String>()
            return QuotaResetEvent(id: id, channel: first.account.label,
                                   windows: names.filter { seen.insert($0).inserted })
        }
        .sorted {
            if $0.id.date != $1.id.date { return $0.id.date < $1.id.date }
            if $0.channel != $1.channel { return $0.channel < $1.channel }
            return $0.id.account < $1.id.account
        }
    }

    func focusRow(in rows: [QuotaRowData]) -> (row: QuotaRowData, heading: String?)? {
        guard let first = rows.first else { return nil }
        switch entry.display.focusMode {
        case .first:
            let firstID = entry.display.windowIDs.first
            let firstAccount = entry.display.accountIDs.first
            let selected = rows.first { $0.id == firstID }
                ?? rows.first { $0.account.id == firstAccount }
            return (selected ?? first, nil)
        case .useNext:
            let hasSelection = !entry.display.accountIDs.isEmpty || !entry.display.windowIDs.isEmpty
            if hasSelection && !entry.isStale,
               let next = upcoming(rows).first(where: { row in
                   row.account.windows.allSatisfy { window in
                       window.remainingPercent > 15 &&
                           (window.resetsAtDate.map { $0 > entry.date } ?? true)
                   }
               }) {
                return (next, "建议先用")
            }
        case .lowest:
            break
        }
        let lowest = rows.filter { $0.window != nil }
            .max { ($0.window?.usedPercent ?? 0) < ($1.window?.usedPercent ?? 0) }
        return (lowest ?? first, lowest == nil ? nil : "最紧张的额度")
    }
}

struct QuotaResetEvent: Identifiable {
    struct ID: Hashable {
        let account: String
        let date: Date
    }

    let id: ID
    let channel: String
    let windows: [String]
}

struct QuotaQuadrant {
    let rows: [QuotaRowData]
    var message: String? = nil
}

struct QuotaRowData: Identifiable {
    enum Item {
        case window(AccountWindow)
        case balance(QuotaBalance)
        case status(String)
    }

    let account: QuotaSnapshot
    let item: Item

    var id: String {
        switch item {
        case .window(let item): return item.id
        case .balance: return "\(account.widgetWindowPrefix):balance"
        case .status: return "\(account.widgetWindowPrefix):status"
        }
    }

    var window: QuotaWindow? {
        if case .window(let item) = item { return item.window }
        return nil
    }

    var reset: Date? { window?.resetsAtDate }
}

struct AccountWindow: Identifiable {
    let id: String
    let window: QuotaWindow
}

extension QuotaSnapshot {
    var widgetWindowPrefix: String { "\(id.utf8.count):\(id)" }

    var widgetWindows: [AccountWindow] {
        var occurrences: [String: Int] = [:]
        return windows.map { window in
            // 不使用用量或重置时间作标识，避免刷新后丢失选择。
            let key = widgetWindowPrefix + [window.kind, window.label ?? ""].map {
                "\($0.utf8.count):\($0)"
            }.joined()
            let index = occurrences[key, default: 0]
            occurrences[key] = index + 1
            return AccountWindow(id: "\(key):\(index)", window: window)
        }
    }
}

extension QuotaWindow {
    var displayName: String {
        if let label, !label.isEmpty { return label }
        switch kind {
        case "session": return "会话"
        case "weekly": return "本周"
        case "monthly": return "本月"
        case "daily": return "每日额度"
        case "period": return "周期"
        default: return kind
        }
    }

    var remainingPercent: Double { max(0, min(100, 100 - usedPercent)) }

    func expectedUsedPercent(at date: Date) -> Double? {
        guard let periodMs, periodMs.isFinite, periodMs > 0,
              let reset = resetsAtDate, reset > date else { return nil }
        return max(0, min(100, (1 - reset.timeIntervalSince(date) * 1000 / periodMs) * 100))
    }

    var resetsAtDate: Date? {
        guard let resetsAt else { return nil }
        return parseISO8601(resetsAt)
    }
}

func resetCountdown(to reset: Date, from date: Date) -> String {
    let seconds = reset.timeIntervalSince(date)
    guard seconds > 0 else { return "DUE" }
    let minutes = Int(seconds / 60)
    guard minutes > 0 else { return "<1m" }
    if minutes < 60 { return "\(minutes)m" }

    let hours = minutes / 60
    if hours < 24 {
        let remainder = minutes % 60
        return remainder == 0 ? "\(hours)h" : "\(hours)h \(remainder)m"
    }

    let days = hours / 24
    let remainder = hours % 24
    return remainder == 0 ? "\(days)d" : "\(days)d \(remainder)h"
}

func resetClock(_ date: Date, from reference: Date, includesDay: Bool = false) -> String {
    let formatter = resetDateFormatter()
    formatter.dateFormat = includesDay || !formatter.calendar.isDate(date, inSameDayAs: reference)
        ? "MMM d HH:mm" : "HH:mm"
    return formatter.string(from: date).uppercased()
}

func resetDay(_ date: Date) -> String {
    let formatter = resetDateFormatter()
    formatter.dateFormat = "MMM d"
    return formatter.string(from: date).uppercased()
}

private func resetDateFormatter() -> DateFormatter {
    var calendar = Calendar(identifier: .gregorian)
    calendar.timeZone = .autoupdatingCurrent
    let formatter = DateFormatter()
    formatter.locale = Locale(identifier: "en_US_POSIX")
    formatter.calendar = calendar
    formatter.timeZone = calendar.timeZone
    return formatter
}
