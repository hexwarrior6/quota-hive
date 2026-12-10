// 一屏配置页：测试表单输入，保存后通知小组件重新拉取。

import SwiftUI
import WidgetKit

struct ContentView: View {
    private struct Status: Equatable {
        var message: String
        var isError: Bool
    }

    @State private var serverURL: String
    @State private var cfClientID: String
    @State private var cfClientSecret: String
    @State private var status: Status?
    @State private var testTask: Task<Void, Never>?

    init() {
        let configuration = try? WidgetSettings.loadConfiguration()
        _serverURL = State(initialValue: configuration?.serverURL ?? "")
        _cfClientID = State(initialValue: configuration?.cloudflareClientID ?? "")
        _cfClientSecret = State(initialValue: configuration?.cloudflareClientSecret ?? "")
    }

    private var draft: WidgetSettings.Configuration {
        .init(serverURL: serverURL, cloudflareClientID: cfClientID, cloudflareClientSecret: cfClientSecret)
    }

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
                    Button("测试连接", action: testConnection)
                        .disabled(testTask != nil)
                    if testTask != nil {
                        Text("测试中…")
                            .font(.caption)
                    } else if let status {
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
                Text("右键已添加的小组件，在「显示内容」里选择整个账号或单个额度窗口。")
                Text("小组件约每 15 分钟自动刷新。")
                Text("点击小组件本体，会用默认浏览器打开 QuotaHive 网页版。")
                    .foregroundStyle(.secondary)
            }
        }
        .formStyle(.grouped)
        .padding()
        .navigationTitle("QuotaHive 设置")
        .onChange(of: draft) {
            cancelTest()
            status = nil
        }
        .onDisappear(perform: cancelTest)
    }

    private func save() {
        cancelTest()
        do {
            try WidgetSettings.saveConfiguration(draft)
            WidgetCenter.shared.reloadAllTimelines()
            status = Status(message: "已保存，小组件将重新拉取", isError: false)
        } catch {
            status = Status(message: "保存失败。\(error.localizedDescription)", isError: true)
        }
    }

    private func testConnection() {
        let configuration = draft
        testTask = Task {
            let result: Status
            do {
                let response = try await QuotaService().fetch(configuration: configuration)
                result = Status(message: "连接成功 · \(response.quotas.count) 个账号", isError: false)
            } catch {
                result = Status(message: error.localizedDescription, isError: true)
            }
            guard !Task.isCancelled else { return }
            status = result
            testTask = nil
        }
    }

    private func cancelTest() {
        testTask?.cancel()
        testTask = nil
    }
}
