// 拉取 QuotaHive 额度快照。小组件按配置版本保存兜底缓存。
import Foundation

public enum QuotaError: LocalizedError {
    case invalidURL
    case missingCredentials
    case invalidResponse
    case http(Int)

    public var errorDescription: String? {
        switch self {
        case .invalidURL: return "请填写有效的 QuotaHive 服务器地址"
        case .missingCredentials: return "请填写 Cloudflare Access Client ID 和 Client Secret"
        case .invalidResponse: return "服务器返回的额度数据格式不正确"
        case .http(let code):
            switch code {
            case 300..<400: return "服务器返回重定向，请检查服务地址和 Cloudflare 服务令牌"
            case 401, 403: return "Cloudflare 服务令牌无效或已过期"
            case 404: return "服务器地址不正确（HTTP 404）"
            default: return "请求失败（HTTP \(code)）"
            }
        }
    }
}

private final class QuotaRequestDelegate: NSObject, URLSessionTaskDelegate {
    func urlSession(
        _ session: URLSession,
        task: URLSessionTask,
        willPerformHTTPRedirection response: HTTPURLResponse,
        newRequest request: URLRequest,
        completionHandler: @escaping (URLRequest?) -> Void
    ) {
        completionHandler(nil)
    }
}

public struct QuotaService {
    public init() {}

    public func fetch(
        configuration: WidgetSettings.Configuration,
        refresh: Bool = false,
        cacheResult: Bool = false
    ) async throws -> QuotasResponse {
        try configuration.validate()
        guard let endpoint = configuration.endpoint else { throw QuotaError.invalidURL }
        var url = endpoint.appendingPathComponent("api/quotas")
        if refresh {
            url.append(queryItems: [URLQueryItem(name: "refresh", value: "1")])
        }

        var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
        request.setValue("application/json", forHTTPHeaderField: "Accept")
        request.setValue(configuration.cloudflareClientID?.trimmingCharacters(in: .whitespacesAndNewlines),
                         forHTTPHeaderField: "CF-Access-Client-Id")
        request.setValue(configuration.cloudflareClientSecret?.trimmingCharacters(in: .whitespacesAndNewlines),
                         forHTTPHeaderField: "CF-Access-Client-Secret")

        let (data, response) = try await URLSession.shared.data(for: request, delegate: QuotaRequestDelegate())
        guard let http = response as? HTTPURLResponse else { throw QuotaError.invalidResponse }
        guard (200..<300).contains(http.statusCode) else { throw QuotaError.http(http.statusCode) }
        guard let decoded = try? JSONDecoder().decode(QuotasResponse.self, from: data), decoded.isValid else {
            throw QuotaError.invalidResponse
        }
        if cacheResult { WidgetSettings.cache(data, for: configuration) }
        return decoded
    }

    public static func cached(for configuration: WidgetSettings.Configuration) -> QuotasResponse? {
        guard let data = WidgetSettings.cachedData(for: configuration),
              let response = try? JSONDecoder().decode(QuotasResponse.self, from: data),
              response.isValid else { return nil }
        return response
    }
}
