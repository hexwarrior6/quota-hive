// 与 web 端 src/types.ts 对齐的额度快照模型（camelCase，直接 Codable 解码 /api/quotas）。

import Foundation

public struct QuotaWindow: Codable, Sendable {
    public var kind: String
    public var label: String?
    public var usedPercent: Double
    public var resetsAt: String?
    public var periodMs: Double?
}

public struct QuotaBalance: Codable, Sendable {
    public var value: Double
    public var currency: String
}

public struct QuotaSnapshot: Codable, Sendable, Identifiable {
    public var id: String
    public var label: String
    public var platform: String
    public var platformName: String?
    public var monogram: String?
    public var status: String
    public var message: String?
    public var checkedAt: String
    public var windows: [QuotaWindow]
    public var balance: QuotaBalance?
}

public struct QuotasResponse: Codable, Sendable {
    public var quotas: [QuotaSnapshot]
    public var generatedAt: String
}

extension QuotasResponse {
    /// 列表使用最早的账号采集时间，缓存命中时该时间不变。
    var checkedDate: Date? { quotas.compactMap { parseISO8601($0.checkedAt) }.min() }

    var isValid: Bool {
        guard parseISO8601(generatedAt) != nil else { return false }
        return quotas.allSatisfy { quota in
            (quota.status == "ok" || quota.status == "error") &&
                parseISO8601(quota.checkedAt) != nil &&
                quota.windows.allSatisfy { (0...100).contains($0.usedPercent) }
        }
    }
}

/// 解析 ISO8601 时间串；带/不带小数秒都兼容，失败返回 nil。
public func parseISO8601(_ string: String) -> Date? {
    guard !string.isEmpty else { return nil }
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    if let date = formatter.date(from: string) { return date }
    formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
    return formatter.date(from: string)
}
