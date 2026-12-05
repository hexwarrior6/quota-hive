# QuotaHive 项目规划

> 状态：T3 协议层已清理，进入独立引擎开发 · 最后更新 2026-12-05
> 旧 T3 阶段的完整调研已归档到 [`docs/archive/PLAN-t3.md`](archive/PLAN-t3.md)，保留上游接口与部署细节。

---

## 1. 定位

QuotaHive 是一个**常驻的额度聚合引擎**：把各 AI 平台的剩余额度、已用比例、重置时间统一成一份中立快照，通过 HTTP API 提供给手机 App、CLI 和其他客户端。

T3 Code 不再是目标客户端。它曾经是第一个出口，现在已移除。

**做**：

- 多平台 collector（官方 API 优先，浏览器抓取兜底）
- 统一 `QuotaSnapshot` 模型
- `GET /api/quotas` + 手动刷新
- 凭据只从环境变量 / `.env` 读，不落仓库
- PWA 前端（手机浏览器 / 添加到主屏）
- 后续：插件目录、CLI

**不做**：

- 不代理模型请求，只回答"还剩多少"
- 不做额度历史趋势（暂时）
- 不自建账号体系（先单用户；跨网络访问前加 token）
- 不为每个客户端维护一套编码逻辑

---

## 2. 架构

```
config.yaml ──→ plugins/<id>/ ──→ QuotaSnapshot ──→ /api/quotas ──→ PWA / CLI
                     ↑                ↑
               src/kit.ts +      cache（TTL + single-flight）
               src/plugins.ts    + /api/providers + /api/reload

public/ ──→ 同源静态托管（PWA，零硬编码提供商，消费 platformName / monogram）
```

- `plugins/<id>/`：每平台一个自包含插件目录（`plugin.json` + `index.ts`），支持 `PLUGINS_DIR` 外置扩展目录；服务端自动扫描注册并感知变更热重载。
- `src/kit.ts` / `src/plugins.ts`：插件契约（`defineProvider`、`ProviderContext`、`params` schema 校验）与动态注册中心。
- `cache.ts`：5 分钟 TTL + single-flight + 负缓存；`?refresh=1` 强制刷新；热重载时自动清空缓存。
- `server.ts`：暴露 `/api/quotas`、`/api/providers`、`/api/reload`、`/health` 与 `public/` 静态托管。
- `public/`：零构建 PWA（原生 HTML/CSS/JS），直接消费 `QuotaSnapshot[]`（含插件注入的 `platformName` 与 `monogram`）。

浏览器型 collector 的原则：**按需启动、用完关闭**，登录态用 `storageState` 存磁盘，不常驻 Chromium。

---

## 3. 统一模型

```ts
type QuotaSnapshot = {
  id: string
  label: string
  platform: string
  status: 'ok' | 'error'
  message?: string
  checkedAt: string
  windows: Array<{
    kind: 'session' | 'weekly' | 'monthly' | 'period'
    usedPercent: number   // 0–100 已用
    resetsAt?: string     // ISO
  }>
  balance?: { value: number; currency: string }
}
```

- `usedPercent` 是"已用"，客户端显示剩余时自行 `100 - usedPercent`。
- 单账号失败返回 `status: 'error'` 的快照，HTTP 仍是 200；一个平台挂了不影响整份列表。
- `balance` 给没有百分比上限的余额型平台。

---

## 4. HTTP 接口

| 方法 | 路径 | 说明 |
|---|---|---|
| GET | `/` | PWA 页面（`public/` 静态托管） |
| GET | `/api/quotas` | `{ quotas: QuotaSnapshot[], generatedAt: string }`，只含启用账号 |
| GET | `/api/quotas?refresh=1` | 跳过 TTL 缓存重新采集 |
| GET | `/api/providers` | `{ providers: ProviderMeta[] }`，列出所有已注册插件与参数契约 |
| POST | `/api/reload` | 主动重新扫描 `plugins/` 与 `config.yaml` 并清空缓存 |
| GET | `/health` | `{ ok: true }`，始终免鉴权 |

鉴权：设置 `API_TOKEN` 后 `/api/*` 需要 `Authorization: Bearer <token>`（常量时间比较）。
默认监听 `127.0.0.1:7860`；手机跨局域网时设 `HOST=0.0.0.0` 并务必设置 `API_TOKEN`（未设置会打印警告）。
PWA 与 API 同源时无需额外配置；单独托管 PWA 时在设置里填引擎地址，服务端已开 CORS。

---

## 5. 账号与凭据

- `config.yaml`：账号列表、collector、`credentialEnv`（只写环境变量名）。
- `.env` / shell：真实密钥；不进仓库、不回显日志。
- 单账号失败 → error 快照；401/403 不做自动重试风暴。
- 商汤额度接口只认控制台 JWT（约 3h）。控制台前端不保存 `refresh_token`，但
  `/oauth2/token` 的授权码响应会返回（scope 含 `offline_access`）。
  一次性截获后注入：
  `npm run sensenova:token -- <refresh_token>`，
  凭据写入 `~/.config/quotahive/sensenova-token.json`（0600），之后每 3h 纯 HTTP 换新并轮换。
  两个商汤池共用一份，single-flight 防止并发重复刷新。
- 后续：凭据健康状态（最后成功时间、是否过期），避免"静默显示旧数据"。

---

## 6. 路线图

1. ✅ 清理 T3 协议层，服务改为 `/api/quotas`
2. ✅ `API_TOKEN` 鉴权 + PWA 前端（零构建，同源托管）
3. ✅ 插件目录 + `kit.ts` 契约：外置 collector 自动注册、热重载、前端零硬编码 + `.agents/skills/quotahive-add-provider`
4. 浏览器型 collector：按需启动 + `storageState`
5. 凭据生命周期与健康状态
6. ✅ CLI / 部署（Docker + `compose.yaml`，支持挂载 `config.yaml`、`plugins/` 与 `data/`）

---

## 7. 已确认 / 待定

**已确认**

- 核心模型与 collector 分层可复用，T3 只是薄出口
- 现有 Copilot / 七牛 / 商汤 collector 测试全绿
- 缓存、single-flight、负缓存行为
- 客户端选型：PWA（免签名、可托管、iOS 浏览器直接可用），不做 Flutter 双端
- `/api/*` 用 `API_TOKEN` Bearer 鉴权；`/health` 与静态资源放行
- 商汤 refresh_token 自动续期已落地并实测：强制过期 → 换新 → 轮换落盘 → 两池采集正常
- 插件 manifest（`plugin.json`）与 `params` schema 校验已落地，4 个现有提供商已迁至 `plugins/`
- 容器化部署文件（`Dockerfile` + `compose.yaml` + `.dockerignore`）已补齐，面向 `127.0.0.1:7860` + Cloudflare Tunnel

**待定**

- 是否加 PWA 推送 / 低额度提醒

---

## 8. 参考

- 旧 T3 阶段调研（协议、HF 部署、上游接口）：[`docs/archive/PLAN-t3.md`](archive/PLAN-t3.md)
- dsh-subusage：https://github.com/kouzakiumi/dsh-subusage
- shuvquota：https://github.com/shuv1337/shuvquota
- TokenHound Copilot 规格：https://github.com/dougcunha/TokenHound/blob/main/docs/specs/11-PROVIDER-COPILOT.md
