// QuotaHive 宿主 App：只承担"配置服务器地址 / token"这一件事。

import SwiftUI

@main
struct QuotaHiveApp: App {
    var body: some Scene {
        WindowGroup("QuotaHive") {
            ContentView()
                .frame(minWidth: 440, minHeight: 360)
        }
    }
}
