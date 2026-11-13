# t3-quota-bridge 项目规划

> 状态：**规划完成，待实现** · 最后更新 2026-11-13
> 本文是后续实现的唯一契约依据，自包含，不依赖任何临时文件。
> 项目为个人自用，目标是把自己能用到的、能查额度的平台（GitHub Copilot、七牛云、商汤等）统一接进 T3 Code 的 **Usage → Limits** 一屏查看。

---

## 1. 目标与边界

**目标**：做一个 HTTP 服务，把各平台的剩余额度翻译成 T3 Code 能读的格式，让所有平台像"订阅账号"一样出现在 T3 的 Limits 页。

**Scope（严格收窄，已与用户确认）**：

- 只服务 T3，**T3 需要什么就实现什么**，不多做
- **不做**自己的网页 / 前端 / 面板 / 静态资源 / CORS
- **不做**登录、用户体系、session
- **不做**数据库、volume、历史趋势、图表
- **不做**定时任务 / cron / worker（是 T3 每 5 分钟来拉我们，不是我们推它）
- **不做**告警、通知
- **不做** LLM 请求转发（名字叫 hub 容易误解：我们只回答"还剩多少额度"，一行流量都不代理；转发是 CLIProxyAPI 本体的活）
- **不实现** CLIProxyAPI 管理 API 的其他几十个端点（`/config`、`/api-keys`、`/usage-queue`、`/logs` …），T3 一个都不会碰

定性：这是一个**无状态的协议适配器**，不是产品、不是代理、不是反代。

---

## 2. T3 usage provider 协议调研结论

### 2.1 关键澄清：不存在官方 "usage provider SDK"

T3 Code（`pingdotgg/t3code`）设置里的 **Settings → Providers → Usage providers → Add hub** 只支持一种来源，配置结构（从本机 T3 Code (Beta) 客户端 `app.asar` 提取的源码确认）：

```ts
UsageLimitSourceConfig = {
  kind: Literal("cliproxy"),   // 只有这一种，没有插件式 SDK
  label?: string,
  url: string,
  managementKey: secret,       // 存在 T3 的 secrets vault
  enabled: boolean
}
```

所谓"T3 usage provider 格式"，实际就是 **CLIProxyAPI 的 management API**。官方文档称之为 "Connect a CLIProxyAPI hub"。

### 2.2 接入方式

```
T3 Code 设置 → Providers → Usage providers → Add hub
  → 选择由哪个 environment 连接
  → 填 URL + management key
  → hub 里的账号出现在 Usage → Limits
```

- **是 T3 的 server 端发请求**（不是浏览器），因此没有 CORS 问题，URL 也可以是内网地址
- 配置落在 T3 的 `settings.json` 的 `usageLimitSources` 下，密钥进 secrets vault
- hub 数据**只喂给 Usage → Limits（剩余额度）**；Usage 里的 token / 成本历史来自本地会话文件，hub 协议注入不了

### 2.3 通信约定

| 项 | 值 |
|---|---|
| URL 规范化 | `base.pathname` 去掉尾部 `management.html` / `/`，补 `/`，再拼 `v0/management/<path>` → **路由必须挂在根路径** |
| 鉴权 | 每个请求 `Authorization: Bearer <managementKey>` |
| 超时 | **15 秒** |
| Content-Type | `application/json` |
| 并发 | T3 以 `concurrency: 4` 并发读账号 |
| 检查频率 | 自动检查至少间隔 5 分钟，界面可手动刷新 |

### 2.4 三个端点（精确契约）

源码 `src/usage/cliproxyApi.ts` 中 `management()` 的规则：`body === undefined` 用 GET，否则用 POST。

#### ① `GET /v0/management/auth-files` → 列账号

```ts
AuthFile = {
  id: string,              // 必填
  auth_index: string,      // 必填
  provider: string,        // 必填
  email?: string,          // 唯一能塞显示名的字段
  disabled?: boolean,
  project_id?: string,
  id_token?: { chatgpt_account_id?, chatgpt_plan_type?, plan_type? }
}
// 响应：{ "files": [AuthFile, ...] }
```

- `provider` **只能是 `codex` / `claude` / `xai` / `antigravity`**，其他值被忽略
- `disabled: true` 的账号被跳过（某平台接口挂了可先关掉）

#### ② `POST /v0/management/api-call` → 读额度

请求体：

```json
{
  "auth_index": "qiniu-main",
  "method": "GET",
  "url": "https://cli-chat-proxy.grok.com/v1/billing?format=credits",
  "header": { "Authorization": "Bearer $TOKEN$" },
  "data": "<可选，POST 时是 JSON 字符串>"
}
```

响应体：

```ts
ApiResponse = { status_code: number, body: string }
// 例：{ "status_code": 200, "body": "{\"config\":{...}}" }
```

**最容易踩的坑**：`body` 必须是 **JSON 字符串**，不是对象（T3 用 `fromJsonString` 解）。`header` 里是 `$TOKEN$` 占位符，**忽略即可**，我们用自己配置的凭据。`url` 也不是真的转发目标——看到它只是知道"要哪种形状"，然后从上游数据里拼出对应 body 返回，一次对外请求都不用发（ccswap 就是这么实现的）。

`status_code` 非 2xx → T3 只把**该账号**标为 unavailable（`probeFailed`），其余账号照常显示。

#### ③ `POST /v0/management/reset-quota` → 空实现

```json
{}
```

仅当用户点 "Use reset" 兑换 Codex 重置额度、且账号 provider 为 `codex` 时才会被调。**我们不伪装成 codex，T3 永远不会调它**，留个空 200 兜底即可。

> 结论：严格最小实现 **只需要前两个端点**。加上 Bearer 校验，T3 侧协议适配约 150 行代码。

### 2.5 四种 provider 形状（额度数据怎么编码）

| 伪装成 | T3 请求的 URL | 需要的 body | 得到的窗口 | 备注 |
|---|---|---|---|---|
| **`xai`** ← 首选 | `https://cli-chat-proxy.grok.com/v1/billing?format=credits` | 见下 | **Monthly / Weekly 一个窗口** + 重置时间 | 最简单、无硬编码 plan 文案，最贴合"月度总额度" |
| `claude` | `https://api.anthropic.com/api/oauth/usage` | 见下 | Session(5h) + Weekly(7d) | 适合"5 小时滚动窗口"类平台；plan 被硬编码成 "Claude Subscription" |
| `codex` | `https://chatgpt.com/backend-api/wham/usage` | 见下 | 5h + 周双窗口 | 最复杂，还会额外调 rate-limit-reset-credits（失败可容忍） |
| `antigravity` | POST + `project_id` + userinfo 两次调用 | 复杂 | — | **不使用** |

**`xai` 形状**（本期只实现这一种）：

```json
{
  "config": {
    "creditUsagePercent": 42.5,
    "currentPeriod": {
      "type": "USAGE_PERIOD_TYPE_MONTHLY",
      "start": "2026-11-01T00:00:00Z",
      "end": "2026-12-01T00:00:00Z"
    }
  }
}
```

- `creditUsagePercent` 是 **0–100 的已用百分比**（T3 显示剩余 = 100 − used）
- `type` 前缀 `USAGE_PERIOD_TYPE_` 会被去掉，`MONTHLY` → "Monthly" 窗口，`WEEKLY` → "Weekly" 窗口
- `currentPeriod.end` 是 ISO 时间，用作重置时间

**`claude` 形状**（以后需要 5h 窗口时加）：

```json
{
  "five_hour": { "utilization": 20, "resets_at": "2026-11-13T09:00:00Z" },
  "seven_day": { "utilization": 55, "resets_at": "2026-11-16T00:00:00Z" },
  "extra_usage": null,
  "limits": []
}
```

`utilization` 是 0–100 已用，`resets_at` 是 ISO 字符串或 `null`。`five_hour` / `seven_day` 可省略或为 `null`。可用 `limits[]` 里 `kind: "weekly_scoped"` 表达模型专属额度。

**`codex` 形状**（备查）：

```json
{
  "plan_type": "plus",
  "rate_limit": {
    "primary_window":   { "used_percent": 20, "reset_at": 1762900000, "limit_window_seconds": 18000 },
    "secondary_window": { "used_percent": 55, "reset_at": 1763500000, "limit_window_seconds": 604800 }
  }
}
```

注意 `reset_at` 是 **Unix 秒（number）**，与另外两种的 ISO 字符串不同。

### 2.6 T3 侧行为（我们不必做的部分）

- 新鲜度 / "read 1m ago" 的 `ageMins` / stale 变灰 / 5 分钟自动检查间隔 —— 都在 T3 侧
- T3 会按 provider 把账号**分组成一张卡片**，每个账号一个分段，点开看 plan / reset
- 同一账号被多个来源报告时只算一次；`Usage → Limits` 会按 provider 池化
- 单个账号读失败 → `unavailable` 标记，不影响整张卡片

---

## 3. 上游额度数据源

协议侧没有悬念，**真正的工作量和不确定性全在"怎么从各平台拿到额度"**。

| 平台 | 数据源 | 状态 |
|---|---|---|
| **GitHub Copilot** | `GET https://api.github.com/copilot_internal/user`（未公开但大量工具在用）。`quota_snapshots.premium_interactions`：`entitlement` / `remaining` / `quota_remaining` / `percent_remaining`；`quota_reset_date_utc` 月重置；`token_based_billing` 区分 AI Credits | 已确认字段（多方印证）。**坑**：只认 `gh auth login` / Copilot 登录产生的 `gho_` OAuth token，`Authorization: token ...`（不是 Bearer），普通 PAT 会 403；`unlimited: true` 是无限额度哨兵值不能当 100%；组织席位不返回个人额度。备用官方接口 `users/{user}/settings/billing/premium_request/usage` |
| **七牛云** | 未查到公开的"剩余额度" API | **待实测**：需在控制台抓包确认，或退化为"配置总额 + 本地计数" |
| **商汤 SenseNova** | 免费档是"1500 次 / 5 小时"滚动限流，疑似无余额 API | **待实测**：同上。若有 5h 窗口，用 `claude` 形状更贴切 |
| 其他（DeepSeek / 硅基流动 / OpenRouter 等） | 多有 `/user/balance` 类接口 | 好做，后续按需加 adapter |

**凭据原则（重要）**：
- 全部走环境变量 / `.env` / HF Secrets，**不写进代码、不落盘、不进镜像、不回显日志**
- **只读，绝不替上游刷新 / 写回 OAuth token**（第三方刷新会把用户的登录顶掉，dsh-subusage 和 ccswap 都踩过）。正因为不负责续期，我们也不需要把新 token 持久化
- 上游返回 401/403 时把该账号标 unavailable，提示用户自己去重新登录，不自动重试到被封

---

## 4. 架构设计

### 4.1 为什么不需要持久化

额度的"状态"本来就在上游，不在我们这儿：请求进来 → 查上游 → 翻译 → 返回 → 结束，不留痕。**无状态 ≠ 内存里什么都不存**，而是"没有任何必须活过重启的数据"。判断标准：**丢掉它，正确性会不会变？**

| 内存里的东西 | 为什么需要 | 丢了会怎样 |
|---|---|---|
| 5 分钟 TTL 缓存 | 上游额度接口有频控（GitHub / Anthropic usage 端点都会 throttle），而 T3 每 5 分钟拉一次 | 下次重查，慢一点而已 |
| 请求合并 single-flight | T3 以 concurrency 4 并发读，同一账号重复查询要合并 | 多打几次上游，结果不变 |
| 凭据 / API key | 查上游要带 | 这是**配置**，启动时注入，本来就不写盘 |

**唯一可能逼出持久化的情况**：某平台完全不给额度值，只能自己按调用次数累加扣减（"配置总额 − 本地计数"）。这个计数重启归零就错了，得落盘。真到那一步，一个 SQLite 文件 + 一个 volume 就够，不上 Postgres。

其他会引入持久化的（本项目不做）：历史趋势、基于变化的阈值告警。

### 4.2 分层

```
collectors/   上游适配层：每平台一个 adapter（含"爬虫"这种退化形态）
              → 统一产出 QuotaSnapshot
hub/          下游适配层：QuotaSnapshot → xai / claude / codex 官方响应形状
server        3 个端点 + Bearer 校验 + 内存缓存/single-flight
config        账号列表 + 凭据引用（指向环境变量名，不是明文）
```

数据流：

```
T3 → GET auth-files     → 列出 config 里的账号
T3 → POST api-call(auth_index) → 找账号 → 取缓存/调 collector
                                 → 按 provider 形状编码 → {status_code, body:"..."}
```

`api-call` 路由逻辑只有一句：`auth_index → 账号 → 上游快照 → 按形状编码`。T3 传来的 `url` 只用于判定形状，不做转发。

### 4.3 统一内部模型（建议）

```ts
type QuotaSnapshot = {
  id: string
  label: string              // "七牛云 · 主账号"
  platform: string
  status: 'ok' | 'error'
  message?: string
  checkedAt: string          // ISO
  windows: Array<{
    kind: 'session' | 'weekly' | 'monthly' | 'period'
    usedPercent: number      // 0–100 已用
    resetsAt?: string        // ISO
  }>
  balance?: { value: number; currency: string }   // 余额型（无上限百分比）
}

type AccountConfig = {
  id: string
  label: string
  provider: 'xai' | 'claude' | 'codex'   // 决定 T3 里怎么显示
  collector: string                       // 用哪个 adapter
  credentialEnv: string                   // 环境变量名
  disabled?: boolean
}
```

### 4.4 缓存与失败降级

- 内存 `Map<auth_index, {snapshot, expiresAt}>`，TTL 5 分钟
- in-flight `Promise` Map 做 single-flight
- 单个 collector 失败 → 该账号返回 `status_code: 502` → T3 标 unavailable，**不让一家平台拖垮整张卡片**
- 不做重试风暴；401/403 停止自动重试

### 4.5 文件结构（计划）

```
Dockerfile
docker-compose.yml
.env.example              # 只列变量名，真 .env 不进 git
config.yaml               # 账号 + 凭据引用
src/
  server.ts               # 3 个路由 + Bearer 校验
  hub/encode.ts           # xai（+ 以后 claude）形状编码
  collectors/
    copilot.ts
    qiniu.ts
    sensenova.ts
    manual.ts             # 静态配置 / 本地计数兜底
  cache.ts
docs/PLAN.md
```

技术选型默认 **TypeScript + Hono + Node 22**（无偏好就这么走；换 Python 则 FastAPI + uvicorn，Dockerfile / compose / 架构全部不变）。

---

## 5. 部署方案

### 5.1 决策

**主力：自己的 Linux 服务器 + Docker Compose**，前面挂 Caddy/Nginx 或 Cloudflare Tunnel 给一个 HTTPS 地址。理由：国内平台额度查询需要国内 IP 和长期会话、常驻进程能做缓存、以后可加反代等第二个服务。

**备用 target：Hugging Face Spaces / Vercel**。因为服务单进程、无状态、只走 443、磁盘重启即丢也无所谓，代码天然兼容，顺手多留一个部署选项几乎零成本。适合只查 Copilot 这类海外 API、或不想开服务器时。

T3 那侧只认一个 HTTPS URL + management key，底下是 Docker / systemd / HF，它完全看不见 —— **这个决定可以最后再改，不影响前面写代码**。

- 若 T3 server 也跑在那台 Linux 上：直接填 `http://127.0.0.1:8318`，零公网暴露
- 若 T3 server 在 Mac 上：需要公网 HTTPS（Tunnel 或 Vercel/HF 的 URL）

### 5.2 Dockerfile / compose / HF 三者关系

- **Dockerfile** = 造**一个镜像**的配方（回答"这程序怎么装"）
- **docker-compose.yml** = 把若干容器**组装成一套系统**（回答"要跑哪几个、怎么连"）。`build: .` 引用同一个 Dockerfile → **上下层关系，不是二选一**
- **HF Spaces** 砍掉了上面那层：只收 Dockerfile、build 单个容器、跑单容器，**不会读 `docker-compose.yml`**（Compose 需要宿主机 Docker daemon 控制权，HF 不给你）。多端口要在**容器内**用 Nginx 反代

**HF 对 Dockerfile 的额外约定**（按这些写，本身就是更规范的通用 Dockerfile，两边通吃）：

| 项 | 要求 |
|---|---|
| 端口 | 对外只暴露 `app_port`（默认 **7860**）。代码读 `process.env.PORT`，默认 7860；compose 里想换就 `environment: PORT=8318` |
| 用户 | 容器以 **UID 1000** 运行：`useradd -u 1000`、`USER user`、`WORKDIR`、`COPY --chown=user`（别用递归 chown，会撑大镜像） |
| 磁盘 | 重启即丢；`/data` 只在运行时存在，**构建期不可用** |
| 出站 | 只允许 80 / 443 / 8080 |
| Build 期密钥 | 要用 `RUN --mount=type=secret,...` —— **本项目用不上**（凭据全在运行时） |
| 部署 | Space 是 git 仓库，`git push` 自动 build + run，不用自己推镜像 |

HF 额外需要 Space 仓库 `README.md` 顶部的 YAML 块：

```yaml
---
title: T3 Quota Bridge
sdk: docker
app_port: 7860
---
```

### 5.3 HF Spaces 现状（2026，已核实官方口径）

- **不再免费**：官方原文 "Static Spaces are free for everyone. **Gradio and Docker Spaces run on compute and require a paid plan to create: PRO for personal accounts**..."。CPU Basic 硬件本身不按小时收费，但新建 Docker Space 要先开 PRO。免费账号只剩 2 个 ZeroGPU Gradio 名额（且不兼容 Docker SDK）
- **休眠**：`cpu-basic` 空闲约 **48 小时**会睡，冷启动 30–90 秒，而 **T3 hub 超时是 15 秒**。T3 每 5 分钟拉一次正常不会睡，但几天不用 T3、或第一次 Add hub 时首个请求大概率超时，需手动刷新一次。只有付费硬件能设 "never sleep"
- **Private Space 不可用**：官方表格里 Private 的 "App accessible via embed URL = No"，匿名访问 `*.hf.space` 返回 404（要 HF 登录态）。T3 只会带 `Bearer <managementKey>`，不会带 HF token → **必须设 Public**，靠自己的 management key 保护。Public 源码可见，但密钥都在 Secrets 里，可接受
- **海外出口 IP**：查七牛云 / 商汤控制台可能被风控；查 `api.github.com` 没问题
- 自定义域名、多服务编排、持久卷都不在免费层能力内

### 5.4 什么时候会被迫回到 compose / 自己的服务器

判断规则两句：

1. **有没有第二个需要独立开关、独立重启、独立伸缩的东西？**（DB、Redis、Caddy、cloudflared、后台 worker）→ 需要编排，HF 单容器开始别扭
2. **有没有必须活过重启的数据？**（历史库、本地计数）→ 需要持久卷，HF 磁盘直接不达标

注意触发点不是"服务数量多"，而是"出现了第二个需要独立管理的生命体"——哪怕只有 2 个（应用 + DB），compose 就有意义；5 个功能写在同一个进程里仍然只是一个容器。

---

## 6. 可借鉴的现成项目

| 项目 | 借鉴点 |
|---|---|
| **ccswap** (`Dudude-bit/ccswap`, Go) | **最接近**：专门为了让 T3 列出账号而伪造 CLIProxyAPI hub。`internal/t3/t3.go` 里 3 个端点 / JSON 契约可直接照搬，且证明 `api-call` 不发对外请求、直接返回自有数据 |
| **dsh-subusage** (`kouzakiumi/dsh-subusage`, 中文, 31 家 provider) | 最好的 adapter 架构参考：额度窗口语义、余额型 vs 窗口型、凭据只读解析、私有接口风险处理。`docs/providers.md` 值得通读 |
| **shuvquota** (`shuv1337/shuvquota`, JS/Bun) | 归一化快照 schema `providers[].accounts[].windows[]`（v2）、CLI + Web dashboard 形态（本项目不做面板，仅参考数据模型） |
| **TokenHound** / **tokenuse.app** / **CopeLimit** / **CodexBar** | Copilot `copilot_internal/user` 字段语义、AI Credits 换算、哨兵值处理 |
| **cliproxy-usage** / **pi-cliproxy-usage** | 同样消费 `/auth-files` + `/api-call` 的小实现 |
| CLIProxyAPI / VibeProxy / cliproxy-rs / sub2api | 生态背景，理解 hub 协议为何长这样 |

**没有发现"把国内第三方平台额度接进 T3"的现成项目** —— ccswap 只做 Claude 账号，dsh-subusage / shuvquota 是独立面板不接 T3。本项目定位是空的。

---

## 7. 实施步骤

**开发环境与部署环境完全分离**：阶段 A（步骤 1–4）全部在本机完成，**不需要 Docker、不需要云主机、不需要域名 / HTTPS**。代码就是个普通 Node 程序，`npm run dev` 直接起一个 HTTP 服务。若 T3 server 也在同一台机器（本机 `~/.t3/userdata` 存在，看起来是），Add hub 里填 `http://127.0.0.1:7860` 即可验证接入闭环。阶段 B（步骤 5）才需要服务器，且因为服务无状态，到时一次性做完即可，不必提前准备。

> Mac 空间不足时尤其如此：Docker Desktop 会占几十 GB（虚拟机 + 镜像缓存），而 Node 22 + 项目依赖只是几十 MB 量级。连"验证镜像能否 build"都可以挪到服务器上做——`docker compose up -d --build` 的构建日志本身就是验证。Dockerfile / compose 完全可以等代码跑通之后再写。

1. 搭 TS + Hono 骨架、`config.yaml` schema、`MANAGEMENT_KEY` 环境变量；实现 2 个必用端点 + 1 个空兜底、`xai` 编码器，用 fixture 写单测（校验 `body` 是 JSON 字符串、非 2xx 降级）
2. 接 **GitHub Copilot**（数据源明确）+ `manual` adapter 把七牛云 / 商汤先占位显示出来，跑通闭环：本地起服务 → T3 设置里 Add hub → Usage → Limits 看到卡片
3. 逐个实测七牛云 / 商汤控制台的额度接口，补真实 collector；确认 `email` 字段在 T3 UI 里的显示效果
4. 加 5 分钟缓存 + single-flight + 失败降级
5. `Dockerfile` + `docker-compose.yml` + `.env.example`，部署到 Linux 服务器，配 HTTPS / Tunnel
6.（可选）留 HF Spaces 的 README 元数据块作为备用 target

---

## 8. 已确认 / 待验证 / 待定

**已确认（源码级）**
- T3 hub 协议：3 个端点、字段、4 种 provider 形状、15s 超时、URL 规范化、并发 4、失败降级行为 —— 依据本机 T3 Code (Beta) 客户端 `app.asar` 中的 `src/usage/cliproxyApi.ts` 与 ccswap `internal/t3/t3.go`
- T3 设置项结构 `UsageLimitSourceConfig = { kind: "cliproxy", ... }`
- 项目无状态、单容器、单进程即可满足需求

**已确认（多方印证）**
- GitHub Copilot 私有接口字段与 token 限制
- HF Spaces 2026 的付费 / 休眠 / 端口 / 网络 / 可见性规则（官方文档）

**待验证（实现时）**
- 七牛云 / 商汤是否有可用额度接口；若无，是否退化为"静态总额 + 本地计数"（**这会引入持久化**）
- `email` 字段在 T3 Limits UI 里的实际渲染（是否被遮罩、能否当平台名用）
- 各上游额度接口的实际限流阈值

**待定**
- 语言：默认 TS + Hono；用户更熟 Python 则换 FastAPI，架构不变
- T3 server 跑在哪台机器（Mac 还是 Linux 服务器）—— 决定 hub URL 是内网还是公网 HTTPS
- 七牛云 / 商汤能否提供 API key，还是只有控制台登录态

---

## 9. 参考资料

- T3 Code 官方 Usage 文档（Connect a CLIProxyAPI hub）：https://github.com/pingdotgg/t3code/blob/main/docs/user/usage.md
- ccswap 的 T3 hub 实现：https://raw.githubusercontent.com/Dudude-bit/ccswap/main/internal/t3/t3.go
- ccswap 包说明：https://pkg.go.dev/github.com/Dudude-bit/ccswap
- CLIProxyAPI 管理 API：https://help.router-for.me/cn/management/api
- dsh-subusage 提供商与额度语义：https://github.com/kouzakiumi/dsh-subusage/blob/main/docs/providers.md
- TokenHound Copilot 规格：https://github.com/dougcunha/TokenHound/blob/main/docs/specs/11-PROVIDER-COPILOT.md
- shuvquota：https://github.com/shuv1337/shuvquota
- HF Docker Spaces：https://huggingface.co/docs/hub/spaces-sdks-docker
- HF Spaces Overview（付费 / 网络 / 可见性）：https://huggingface.co/docs/hub/spaces-overview
- HF Spaces 硬件与休眠：https://huggingface.co/docs/hub/spaces-gpus
