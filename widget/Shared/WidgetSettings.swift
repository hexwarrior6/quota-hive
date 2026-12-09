// 宿主 App 与 Widget 扩展共享的配置与缓存。
// 约束：Widget 扩展被 App Sandbox 限制，只能读写自己容器内的文件；
// 宿主 App 不开沙箱，可以直接写扩展容器的绝对路径。
// 两边约定同一份 JSON：容器目录下的 config.json（配置）与 cache.json（兜底缓存）。

import Foundation

public enum WidgetSettings {
    public static let extensionBundleID = "com.hex6.quotahive.widget"

    private struct Config: Codable {
        // 全部可选：容器里可能出现缺字段的旧/手写 config.json，解码不应失败
        var serverURL: String?
        var apiToken: String?  // 向后兼容：老配置可能仍有这个字段（现已不用）
        var forceRefresh: Bool?
        var cloudflareClientID: String?
        var cloudflareClientSecret: String?
    }

    // Cloudflare Access 服务令牌（方案 B：API 侧用 CF 头鉴权）
    public static var cloudflareClientID: String {
        get { loadConfig().cloudflareClientID ?? "" }
        set { var config = loadConfig(); config.cloudflareClientID = newValue; saveConfig(config) }
    }

    public static var cloudflareClientSecret: String {
        get { loadConfig().cloudflareClientSecret ?? "" }
        set { var config = loadConfig(); config.cloudflareClientSecret = newValue; saveConfig(config) }
    }

    /// 是否运行在 Widget 扩展进程内
    private static var isExtension: Bool {
        #if QUOTAHIVE_EXTENSION
        return true
        #else
        return false
        #endif
    }

    /// 扩展容器根目录（沙箱内 NSHomeDirectory() 即容器 Data）；
    /// 宿主 App 拼出扩展容器的绝对路径。
    private static var containerDir: URL {
        let home = URL(fileURLWithPath: NSHomeDirectory())
        if isExtension {
            return home
        }
        return home.appendingPathComponent("Library/Containers/\(extensionBundleID)/Data")
    }

    private static var configURL: URL { containerDir.appendingPathComponent("config.json") }
    private static var cacheURL: URL { containerDir.appendingPathComponent("cache.json") }

    private static func loadConfig() -> Config {
        guard let data = try? Data(contentsOf: configURL) else { return Config() }
        return (try? JSONDecoder().decode(Config.self, from: data)) ?? Config()
    }

    private static func saveConfig(_ config: Config) {
        do {
            try FileManager.default.createDirectory(at: containerDir, withIntermediateDirectories: true)
            let data = try JSONEncoder().encode(config)
            try data.write(to: configURL, options: .atomic)
        } catch {
            NSLog("QuotaHive: 写入配置失败 \(error.localizedDescription)")
        }
    }

    /// QuotaHive 服务根地址，例如 https://your-host.example.com
    public static var serverURL: String {
        get { loadConfig().serverURL ?? "" }
        set { var config = loadConfig(); config.serverURL = newValue; saveConfig(config) }
    }

    /// 已废弃：生产 API 改用 Cloudflare Access 服务令牌鉴权，无需 Bearer token。
    /// 保留 setter 仅为兼容旧配置写入。
    public static var apiToken: String {
        get { loadConfig().apiToken ?? "" }
        set { var config = loadConfig(); config.apiToken = newValue; saveConfig(config) }
    }

    /// 配置问题描述；返回 nil 表示配置可用。
    /// 不再只校验服务器地址：CF 服务令牌缺失时若放行，用户只会看到难懂的 HTTP 401。
    public static var configProblem: String? {
        if serverURL.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return "请打开 QuotaHive App 填写服务器地址"
        }
        let id = cloudflareClientID.trimmingCharacters(in: .whitespacesAndNewlines)
        let secret = cloudflareClientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        if id.isEmpty || secret.isEmpty {
            return "请打开 QuotaHive App 填写 Cloudflare 服务令牌"
        }
        return nil
    }

    public static var hasConfig: Bool { configProblem == nil }

    /// 手动刷新标记：由刷新按钮置位，Provider 下次拉取时消费并清零
    public static var forceRefresh: Bool {
        get { loadConfig().forceRefresh ?? false }
        set { var config = loadConfig(); config.forceRefresh = newValue; saveConfig(config) }
    }

    /// 最近一次成功拉取的原始 JSON，作为兜底展示
    public static var cachedData: Data? {
        get { try? Data(contentsOf: cacheURL) }
        set {
            guard let data = newValue else { return }
            try? FileManager.default.createDirectory(at: containerDir, withIntermediateDirectories: true)
            try? data.write(to: cacheURL, options: .atomic)
        }
    }
}
