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
