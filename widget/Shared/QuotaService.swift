// 拉取 QuotaHive 额度快照；成功后把原始 JSON 写入 App Group 作为兜底缓存。

import Foundation

public enum QuotaError: LocalizedError {
    case invalidURL
    case http(Int)

    public var errorDescription: String? {
        switch self {
        case .invalidURL: return "服务器地址无效"
        case .http(let code):
            switch code {
            case 401, 403: return "Cloudflare 服务令牌无效或已过期"
            case 404: return "服务器地址不正确（HTTP 404）"
            default: return "请求失败（HTTP \(code)）"
            }
        }
    }
}

public struct QuotaService {
    public init() {}

    /// 拉取 /api/quotas。refresh=true 时请求服务端跳过 5 分钟 TTL 缓存。
    public func fetch(refresh: Bool = false) async throws -> QuotasResponse {
        let base = WidgetSettings.serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !base.isEmpty, let root = URL(string: base), root.host != nil else {
            throw QuotaError.invalidURL
        }
        var url = root.appendingPathComponent("api/quotas")
        if refresh {
            url.append(queryItems: [URLQueryItem(name: "refresh", value: "1")])
        }

        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.timeoutInterval = 20
        // Cloudflare Access 服务令牌鉴权（方案 B：API 侧被 CF 边缘保护）
        let cfID = WidgetSettings.cloudflareClientID.trimmingCharacters(in: .whitespacesAndNewlines)
        let cfSecret = WidgetSettings.cloudflareClientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        if !cfID.isEmpty {
            request.setValue(cfID, forHTTPHeaderField: "CF-Access-Client-Id")
        }
        if !cfSecret.isEmpty {
            request.setValue(cfSecret, forHTTPHeaderField: "CF-Access-Client-Secret")
        }

        let (data, response) = try await URLSession.shared.data(for: request)
        if let http = response as? HTTPURLResponse, !(200..<300).contains(http.statusCode) {
            throw QuotaError.http(http.statusCode)
        }
        let decoded = try JSONDecoder().decode(QuotasResponse.self, from: data)
        WidgetSettings.cachedData = data
        return decoded
    }

    /// 读兜底缓存（拉取失败时展示最近一次成功的数据）
    public static func cached() -> QuotasResponse? {
        guard let data = WidgetSettings.cachedData else { return nil }
        return try? JSONDecoder().decode(QuotasResponse.self, from: data)
    }
}
