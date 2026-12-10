import AppIntents
import Foundation

enum FocusMode: String, AppEnum {
    case lowest
    case first
    case useNext

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "小卡聚焦方式"
    static let caseDisplayRepresentations: [Self: DisplayRepresentation] = [
        .lowest: "最紧张的额度",
        .first: "首个所选额度",
        .useNext: "建议先用",
    ]
}

protocol QuotaDisplayIntent: WidgetConfigurationIntent {
    var items: [WidgetDisplayItem]? { get }
    var accounts: [WidgetAccount]? { get }
    var windows: [WidgetWindow]? { get }
    var showCountdown: Bool { get }
    var showResetTime: Bool { get }
    var focusMode: FocusMode { get }
    var quadrantChannels: [WidgetDisplayItem?] { get }
}

extension QuotaDisplayIntent {
    var focusMode: FocusMode { .lowest }
    var quadrantChannels: [WidgetDisplayItem?] { [] }

    var displayOptions: DisplayOptions {
        var options: DisplayOptions
        if let items {
            options = DisplayOptions(
                items: items, focusMode: focusMode,
                showCountdown: showCountdown, showResetTime: showResetTime
            )
        } else {
            options = DisplayOptions(
                accountIDs: (accounts ?? []).map(\.id),
                windowIDs: (windows ?? []).map(\.id),
                focusMode: focusMode,
                showCountdown: showCountdown,
                showResetTime: showResetTime
            )
        }
        options.quadrantChannels = quadrantChannels
        return options
    }
}

struct DisplayOptions {
    var accountIDs: [String] = []
    var windowIDs: [String] = []
    var focusMode: FocusMode = .lowest
    var showCountdown = true
    var showResetTime = true
    var includesEntireAccount = false
    var quadrantChannels: [WidgetDisplayItem?] = []

    init(accountIDs: [String] = [], windowIDs: [String] = [], focusMode: FocusMode = .lowest,
         showCountdown: Bool = true, showResetTime: Bool = true, includesEntireAccount: Bool = false) {
        self.accountIDs = accountIDs
        self.windowIDs = windowIDs
        self.focusMode = focusMode
        self.showCountdown = showCountdown
        self.showResetTime = showResetTime
        self.includesEntireAccount = includesEntireAccount
    }

    init(items: [WidgetDisplayItem], focusMode: FocusMode, showCountdown: Bool, showResetTime: Bool) {
        let selected = items.contains { $0.id == WidgetDisplayItem.all.id } ? [] : items
        self.init(
            accountIDs: selected.compactMap { $0.selectionID(prefix: WidgetDisplayItem.accountPrefix) },
            windowIDs: selected.compactMap { $0.selectionID(prefix: WidgetDisplayItem.windowPrefix) },
            focusMode: focusMode, showCountdown: showCountdown, showResetTime: showResetTime,
            includesEntireAccount: true
        )
    }

    func showsCountdown(inSchedule: Bool) -> Bool {
        showCountdown || (inSchedule && !showResetTime)
    }
}

struct DisplayConfiguration: QuotaDisplayIntent {
    static let title: LocalizedStringResource = "编辑 QuotaHive 小组件"

    static var parameterSummary: some ParameterSummary {
        Summary {
            \.$items
            \.$showCountdown
            \.$showResetTime
        }
    }

    @Parameter(title: "显示内容")
    var items: [WidgetDisplayItem]?

    // 保留原字段以读取既有小组件的配置。新编辑面板只展示合并后的选择器。
    @Parameter(title: "显示账号（留空显示全部）")
    var accounts: [WidgetAccount]?

    @Parameter(title: "显示额度窗口（留空显示全部）")
    var windows: [WidgetWindow]?

    @Parameter(title: "显示重置倒计时", default: true)
    var showCountdown: Bool

    @Parameter(title: "显示重置时刻", default: true)
    var showResetTime: Bool
}

struct ComparisonConfiguration: QuotaDisplayIntent {
    static let title: LocalizedStringResource = "编辑额度对比"

    static var parameterSummary: some ParameterSummary {
        Switch(.widgetFamily) {
            Case(.systemSmall) {
                Summary {
                    \.$leftChannel
                    \.$showCountdown
                    \.$showResetTime
                }
            }
            Case(.systemMedium) {
                Summary {
                    \.$leftChannel
                    \.$rightChannel
                    \.$showCountdown
                    \.$showResetTime
                }
            }
            DefaultCase {
                Summary {
                    \.$leftChannel
                    \.$rightChannel
                    \.$bottomLeftChannel
                    \.$bottomRightChannel
                    \.$showCountdown
                    \.$showResetTime
                }
            }
        }
    }

    @Parameter(title: "左上渠道", query: WidgetQuadrantQuery())
    var leftChannel: WidgetDisplayItem?

    @Parameter(title: "右上渠道", query: WidgetQuadrantQuery())
    var rightChannel: WidgetDisplayItem?

    @Parameter(title: "左下渠道", query: WidgetQuadrantQuery())
    var bottomLeftChannel: WidgetDisplayItem?

    @Parameter(title: "右下渠道", query: WidgetQuadrantQuery())
    var bottomRightChannel: WidgetDisplayItem?

    var quadrantChannels: [WidgetDisplayItem?] {
        [leftChannel, rightChannel, bottomLeftChannel, bottomRightChannel]
    }

    @Parameter(title: "显示内容") var items: [WidgetDisplayItem]?
    @Parameter(title: "显示账号（留空显示全部）") var accounts: [WidgetAccount]?
    @Parameter(title: "显示额度窗口（留空显示全部）") var windows: [WidgetWindow]?
    @Parameter(title: "显示重置倒计时", default: true) var showCountdown: Bool
    @Parameter(title: "显示重置时刻", default: true) var showResetTime: Bool
}

struct FocusConfiguration: QuotaDisplayIntent {
    static let title: LocalizedStringResource = "编辑额度聚焦"

    static var parameterSummary: some ParameterSummary {
        Summary {
            \.$items
            \.$focusMode
            \.$showCountdown
            \.$showResetTime
        }
    }

    @Parameter(title: "显示内容")
    var items: [WidgetDisplayItem]?

    // 保留原字段以读取既有小组件的配置。新编辑面板只展示合并后的选择器。
    @Parameter(title: "显示账号（留空显示全部）")
    var accounts: [WidgetAccount]?

    @Parameter(title: "显示额度窗口（留空显示全部）")
    var windows: [WidgetWindow]?

    @Parameter(title: "聚焦方式", default: .lowest)
    var focusMode: FocusMode

    @Parameter(title: "显示重置倒计时", default: true)
    var showCountdown: Bool

    @Parameter(title: "显示重置时刻", default: true)
    var showResetTime: Bool
}

struct WidgetAccount: AppEntity {
    let id: String
    let name: String

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "额度账号"
    static let defaultQuery = WidgetAccountQuery()

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }
}

struct WidgetAccountQuery: EntityQuery {
    func suggestedEntities() async throws -> [WidgetAccount] {
        cachedAccounts().map { WidgetAccount(id: $0.id, name: $0.label) }
    }

    func entities(for identifiers: [String]) async throws -> [WidgetAccount] {
        let accounts = try await suggestedEntities()
        return identifiers.map { id in
            accounts.first { $0.id == id } ?? WidgetAccount(id: id, name: "暂不可用的账号")
        }
    }
}

struct WidgetWindow: AppEntity {
    let id: String
    let name: String
    let accountName: String

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "额度窗口"
    static let defaultQuery = WidgetWindowQuery()

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)", subtitle: "\(accountName)")
    }
}

struct WidgetWindowQuery: EntityQuery {
    func suggestedEntities() async throws -> [WidgetWindow] {
        cachedAccounts().flatMap { account in
            account.widgetWindows.map {
                WidgetWindow(id: $0.id, name: $0.window.displayName, accountName: account.label)
            }
        }
    }

    func entities(for identifiers: [String]) async throws -> [WidgetWindow] {
        let windows = try await suggestedEntities()
        return identifiers.map { id in
            windows.first { $0.id == id }
                ?? WidgetWindow(id: id, name: "暂不可用的额度窗口", accountName: "")
        }
    }
}

private func cachedAccounts() -> [QuotaSnapshot] {
    guard let configuration = try? WidgetSettings.loadConfiguration() else { return [] }
    return QuotaService.cached(for: configuration)?.quotas ?? []
}

struct WidgetDisplayItem: AppEntity {
    static let accountPrefix = "account:"
    static let windowPrefix = "window:"
    static let all = Self(id: "all", name: "全部账号与窗口")
    static let automatic = Self(id: "automatic", name: "自动填充")
    static let empty = Self(id: "empty", name: "留空")

    let id: String
    let name: String

    static let typeDisplayRepresentation: TypeDisplayRepresentation = "显示内容"
    static let defaultQuery = WidgetDisplayItemQuery()

    var displayRepresentation: DisplayRepresentation {
        DisplayRepresentation(title: "\(name)")
    }

    func selectionID(prefix: String) -> String? {
        guard id.hasPrefix(prefix) else { return nil }
        return String(id.dropFirst(prefix.count))
    }
}

struct WidgetDisplayItemQuery: EntityQuery {
    func suggestedEntities() async throws -> [WidgetDisplayItem] {
        [.all] + Self.accountItems()
    }

    static func accountItems() -> [WidgetDisplayItem] {
        cachedAccounts().flatMap { account in
            let wholeAccount = WidgetDisplayItem(
                id: WidgetDisplayItem.accountPrefix + account.id,
                name: "\(account.label) · 整个账号"
            )
            let windows = account.widgetWindows.map {
                WidgetDisplayItem(
                    id: WidgetDisplayItem.windowPrefix + $0.id,
                    name: "\(account.label) · \($0.window.displayName)"
                )
            }
            return [wholeAccount] + windows
        }
    }

    func entities(for identifiers: [String]) async throws -> [WidgetDisplayItem] {
        Self.resolve(identifiers, in: [.all, .automatic, .empty] + Self.accountItems())
    }

    static func resolve(_ identifiers: [String], in items: [WidgetDisplayItem]) -> [WidgetDisplayItem] {
        identifiers.map { id in
            items.first { $0.id == id }
                ?? WidgetDisplayItem(id: id, name: "暂不可用的额度")
        }
    }
}

struct WidgetQuadrantQuery: EntityQuery {
    func defaultResult() async -> WidgetDisplayItem? {
        .automatic
    }

    func suggestedEntities() async throws -> [WidgetDisplayItem] {
        [.automatic, .empty] + Self.menuItems(for: cachedAccounts())
    }

    static func menuItems(for accounts: [QuotaSnapshot]) -> [WidgetDisplayItem] {
        accounts.map { account in
            let id = WidgetDisplayItem.accountPrefix + account.id
            guard let separator = account.label.range(of: " · ") else {
                return WidgetDisplayItem(id: id, name: account.label)
            }
            let name = account.label[..<separator.lowerBound].trimmingCharacters(in: .whitespaces)
            let accountName = account.label[separator.upperBound...].trimmingCharacters(in: .whitespaces)
            guard !name.isEmpty, !accountName.isEmpty else {
                return WidgetDisplayItem(id: id, name: account.label)
            }
            return WidgetDisplayItem(id: id, name: "\(name)（\(accountName)）")
        }
    }

    func entities(for identifiers: [String]) async throws -> [WidgetDisplayItem] {
        WidgetDisplayItemQuery.resolve(identifiers, in: try await suggestedEntities())
    }
}
