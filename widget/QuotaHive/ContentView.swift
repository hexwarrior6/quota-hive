// 一屏配置页：填服务器地址与可选 token，保存后通知所有小组件重新拉取。

import SwiftUI
import WidgetKit

struct ContentView: View {
    private struct Status: Equatable {
        var message: String
        var isError: Bool
    }

    @State private var serverURL = WidgetSettings.serverURL
    @State private var cfClientID = WidgetSettings.cloudflareClientID
    @State private var cfClientSecret = WidgetSettings.cloudflareClientSecret
    @State private var status: Status?

    var body: some View {
        Form {
            Section("服务器") {
                TextField(
                    "https://your-quota-hive.example.com",
                    text: $serverURL,
                    prompt: Text("QuotaHive 服务地址")
                )
                .textFieldStyle(.roundedBorder)

                TextField("Cloudflare Access Client ID", text: $cfClientID)
                    .textFieldStyle(.roundedBorder)
                SecureField("Cloudflare Access Client Secret", text: $cfClientSecret)
                    .textFieldStyle(.roundedBorder)

                HStack(spacing: 12) {
                    Button("保存") { save() }
                    Button("测试连接") {
                        Task { await testConnection() }
                    }
                    if let status {
                        Text(status.message)
                            .font(.caption)
                            .foregroundStyle(status.isError ? .red : .green)
                            .lineLimit(2)
                    }
                }
                .padding(.top, 4)
            }

            Section("使用方式") {
                Text("保存后，在桌面或通知中心右键 → 编辑小组件，搜索 QuotaHive 添加即可。")
                Text("小组件约每 15 分钟自动刷新；点小组件右上角的刷新按钮可以立即更新。")
                Text("点击小组件本体，会用默认浏览器打开 QuotaHive 网页版。")
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .padding()
        .navigationTitle("QuotaHive 设置")
    }

    private func save() {
        WidgetSettings.serverURL = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        WidgetSettings.cloudflareClientID = cfClientID.trimmingCharacters(in: .whitespacesAndNewlines)
        WidgetSettings.cloudflareClientSecret = cfClientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        WidgetCenter.shared.reloadAllTimelines()
        status = Status(message: "已保存，小组件将重新拉取", isError: false)
    }

    private func testConnection() async {
        // 先按当前输入即时保存，便于直接验证
        WidgetSettings.serverURL = serverURL.trimmingCharacters(in: .whitespacesAndNewlines)
        WidgetSettings.cloudflareClientID = cfClientID.trimmingCharacters(in: .whitespacesAndNewlines)
        WidgetSettings.cloudflareClientSecret = cfClientSecret.trimmingCharacters(in: .whitespacesAndNewlines)
        do {
            let response = try await QuotaService().fetch(refresh: true)
            status = Status(message: "连接成功：\(response.quotas.count) 个账号", isError: false)
        } catch {
            status = Status(message: error.localizedDescription, isError: true)
        }
    }
}
