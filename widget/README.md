# QuotaHive Widget（macOS 桌面小组件）

在 macOS 桌面 / 通知中心显示 QuotaHive 各账号额度剩余的 WidgetKit 小组件。
位于主仓库 `quota-hive` 的 `widget/` 子目录，仅通过 `GET /api/quotas` 取数，web 端零改动。

## 工程结构

```
widget/
├── project.yml                 # xcodegen 工程定义（不要手改 .xcodeproj）
├── QuotaHive/                  # 宿主 App：服务器地址与 Cloudflare Access 服务令牌
├── QuotaHiveWidget/            # Widget 扩展：TimelineProvider + 小/中/大三种尺寸视图
└── Shared/                     # 两边共享：快照模型、共享配置、拉取服务
```

- 配置（服务器地址、Cloudflare Access Client ID 和 Client Secret）与缓存以 JSON 文件形式存放在 Widget 扩展的容器
  `~/Library/Containers/com.hex6.quotahive.widget/Data/`：宿主 App 直接写这个路径，
  沙箱化的扩展在自己容器内读写同一份。小组件仅回退到当前连接配置的缓存。
- 小组件约每 15 分钟由系统调度刷新一次。右上角刷新按钮请 WidgetKit 尽快重新加载，并让服务端跳过 TTL 缓存。
- 点击小组件本体打开网页版 QuotaHive。
- Widget 扩展必须开启 App Sandbox 才会被系统注册。签名沿用 mailingo 的做法：
  手动使用本机 "Apple Development" 证书（团队 `75Q23985G5`），离线可签、身份稳定；
  同时关闭 `ENABLE_DEBUG_DYLIB`（Debug Dylib 会让扩展宿主找不到入口类）。

## 构建

```bash
cd ~/HexCode/quotahive/widget
xcodegen generate
open QuotaHiveWidget.xcodeproj
```

在 Xcode 里选 `QuotaHive` scheme → Run（⌘R）。签名用本机 "Apple Development"
证书（团队 `75Q23985G5`），手动签名、无需 provisioning profile。

## 安装小组件

1. 运行宿主 App，填写 QuotaHive 的 HTTPS 地址、Cloudflare Access Client ID 和 Client Secret。点「测试连接」确认成功后，再点「保存」应用到小组件。
2. 在桌面右键 → 编辑小组件（或打开通知中心底部「编辑小组件」），搜索 QuotaHive，拖一个尺寸到桌面。

## 视觉

沿用 Hex6 VI：墨黑底 `#080B0C`、暖白字 `#F7F5EF`、橙色 `#FF6A2B` 仅做焦点、
剩余量左锚右缩的进度条。
