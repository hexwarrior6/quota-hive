// 宿主 App 与 Widget 扩展通过扩展容器共享配置与缓存。
import CryptoKit
import Foundation

public enum WidgetSettings {
    private static let extensionBundleID = "com.hex6.quotahive.widget"

    public struct Configuration: Codable, Equatable {
        // 可选字段兼容已有配置，包括只保存了部分字段的版本。
        var serverURL: String?
        var cloudflareClientID: String?
        var cloudflareClientSecret: String?
        fileprivate var revision: UUID?

        init(serverURL: String? = nil, cloudflareClientID: String? = nil, cloudflareClientSecret: String? = nil) {
            self.serverURL = serverURL?.trimmingCharacters(in: .whitespacesAndNewlines)
            self.cloudflareClientID = cloudflareClientID?.trimmingCharacters(in: .whitespacesAndNewlines)
            self.cloudflareClientSecret = cloudflareClientSecret?.trimmingCharacters(in: .whitespacesAndNewlines)
        }

        var endpoint: URL? {
            guard let address = serverURL?.trimmingCharacters(in: .whitespacesAndNewlines),
                  let url = URL(string: address),
                  let scheme = url.scheme?.lowercased(), ["https", "http"].contains(scheme),
                  let host = url.host, !host.isEmpty,
                  url.user == nil, url.password == nil, url.query == nil, url.fragment == nil else {
                return nil
            }
            return url
        }

        func validate() throws {
            guard endpoint != nil else { throw QuotaError.invalidURL }
            guard let id = cloudflareClientID?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty,
                  let secret = cloudflareClientSecret?.trimmingCharacters(in: .whitespacesAndNewlines), !secret.isEmpty else {
                throw QuotaError.missingCredentials
            }
        }

        fileprivate func hasSameConnection(as other: Self) -> Bool {
            serverURL == other.serverURL &&
                cloudflareClientID == other.cloudflareClientID &&
                cloudflareClientSecret == other.cloudflareClientSecret
        }

        fileprivate var cacheKey: String? {
            // 旧版配置没有 revision，也能按连接隔离缓存。
            let fields = [revision?.uuidString, serverURL, cloudflareClientID, cloudflareClientSecret]
            guard let data = try? JSONEncoder().encode(fields) else { return nil }
            let digest = SHA256.hash(data: data)
            return digest.map { String(format: "%02x", $0) }.joined()
        }
    }

    private static var containerDir: URL {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        #if QUOTAHIVE_EXTENSION
        return home
        #else
        return home.appendingPathComponent("Library/Containers/\(extensionBundleID)/Data")
        #endif
    }

    private static var configURL: URL { containerDir.appendingPathComponent("config.json") }
    private static var refreshURL: URL { containerDir.appendingPathComponent("refresh-request") }

    public static func loadConfiguration() throws -> Configuration {
        do {
            let data = try Data(contentsOf: configURL)
            return try JSONDecoder().decode(Configuration.self, from: data)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile {
            return Configuration()
        }
    }

    public static func saveConfiguration(_ configuration: Configuration) throws {
        try configuration.validate()
        let previous = try? loadConfiguration()
        var saved = configuration
        if let previous, previous.hasSameConnection(as: saved), let revision = previous.revision {
            saved.revision = revision
        } else {
            saved.revision = UUID()
        }
        try write(try JSONEncoder().encode(saved), to: configURL)
        if let previous, previous.cacheKey != saved.cacheKey, let oldCache = cacheURL(for: previous) {
            try? FileManager.default.removeItem(at: oldCache)
        }
    }

    // 刷新标记独立于配置文件。读取消费时不会覆盖宿主刚保存的配置。
    static func requestRefresh() throws {
        try write(Data(), to: refreshURL)
    }

    static func consumeRefreshRequest() -> Bool {
        do {
            try FileManager.default.removeItem(at: refreshURL)
            return true
        } catch {
            return false
        }
    }

    private static func cacheURL(for configuration: Configuration) -> URL? {
        configuration.cacheKey.map { containerDir.appendingPathComponent("cache-\($0).json") }
    }

    static func cachedData(for configuration: Configuration) -> Data? {
        guard let url = cacheURL(for: configuration) else { return nil }
        return try? Data(contentsOf: url)
    }

    static func cache(_ data: Data, for configuration: Configuration) {
        guard let current = try? loadConfiguration(), current.cacheKey == configuration.cacheKey,
              let url = cacheURL(for: configuration) else { return }
        do {
            try write(data, to: url)
        } catch {
            NSLog("QuotaHive: 写入额度缓存失败")
        }
    }

    private static func write(_ data: Data, to url: URL) throws {
        try FileManager.default.createDirectory(at: containerDir, withIntermediateDirectories: true)
        try data.write(to: url, options: .atomic)
    }
}
