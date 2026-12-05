---
name: quotahive-add-provider
description: >-
  Guide for adding, modifying, or removing AI provider plugins in QuotaHive.
  Use when asked to support a new AI provider/platform, drop a collector plugin
  into QuotaHive, update plugin manifest/params, or configure a new account in
  config.yaml without touching core server or frontend code.
---

# QuotaHive 新增 / 修改提供商插件指南

QuotaHive 采用**插件目录自动发现**架构：核心服务端（`src/`）与 PWA 前端（`public/`）不硬编码任何提供商。新增或修改一个提供商只需在插件目录放置（或编辑）对应文件夹，并在 `config.yaml` 中添加账号即可。

## 1. 目录与文件位置

每个提供商是一个独立目录，放在以下任一根目录中：

- 仓库内置目录：`plugins/<provider-id>/`
- 服务端外置目录：环境变量 `PLUGINS_DIR`（多目录用 `:` 或 `;` 分隔）指定的路径下的 `<provider-id>/`

目录结构：

```text
plugins/<provider-id>/
├── plugin.json        # 必需：插件清单、前端展示名、角标、凭据说明与 params 校验契约
├── index.ts           # 必需（或通过 manifest.entry 指定）：导出 defineProvider({ collect })
└── ...                # 可选：私有辅助模块（如 auth.ts / parser.ts）
```

可选配套文件（按需）：
- 离线调试样例：`fixtures/<provider-id>.json`
- 单元测试：`test/<provider-id>.test.ts`
- 环境变量示例：`.env.example`（仅变量名与注释，绝不写真实密钥）

> **禁止修改核心硬编码**：不要在 `src/collectors/index.ts`、`src/config.ts`、`src/types.ts` 或 `public/app.js` 中硬编码提供商分支或展示映射。

---

## 2. `plugin.json` 清单格式

```json
{
  "id": "deepseek",
  "name": "DeepSeek",
  "monogram": "DS",
  "platform": "deepseek",
  "description": "DeepSeek 开放平台余额查询",
  "entry": "index.ts",
  "credential": {
    "required": true,
    "envHint": "DEEPSEEK_API_KEY（平台 API Key）"
  },
  "params": {
    "warnThreshold": {
      "type": "number",
      "required": false,
      "positive": true,
      "description": "可选自定义参数"
    }
  }
}
```

### 字段说明

| 字段 | 必填 | 规则 |
|---|---|---|
| `id` | 是 | 小写字母、数字、连字符（`/^[a-z0-9][a-z0-9-]*$/`），对应 `config.yaml` 的 `collector` |
| `name` | 是 | 前端卡片副标题显示名（如 `"GitHub Copilot"`、`"七牛云"`） |
| `monogram` | 是 | PWA 卡片左上角角标 1–2 个字符（如 `"GH"`、`"七"`、`"DS"`） |
| `platform` | 否 | 写入 `QuotaSnapshot.platform` 的平台标识，默认等于 `id` |
| `description` | 否 | 插件说明（`GET /api/providers` 会返回） |
| `entry` | 否 | 入口文件名（相对插件目录，不能越出目录），默认 `"index.ts"` |
| `credential` | 否 | `{ required?: boolean, envHint?: string, description?: string }` |
| `params` | 否 | `Record<string, ParamFieldSchema>`，用于启动与热重载时校验账号 `params` |

### `params.<key>` 支持的校验类型

- `type`: `"string" | "number" | "boolean" | "windows"`
- `required?: boolean`（默认 `false`）
- `nonEmpty?: boolean`（`string` 默认禁止空串）
- `positive?: boolean` / `min?: number` / `max?: number`（`number` 适用）
- `description?: string`

---

## 3. `index.ts` 实现规范（`src/kit.ts` 契约）

从 `../../src/kit.js`（外置目录请使用对应的 `src/kit.ts` 路径）导入工具函数和类型，并默认导出 `defineProvider({ collect })`：

```ts
import {
  clampPercent,
  defineProvider,
  num,
  str,
  type AccountConfig,
  type ProviderContext,
  type QuotaSnapshot,
} from '../../src/kit.js'

const ENDPOINT = 'https://api.example.com/user/balance'

export function parseExampleResponse(
  payload: unknown,
  checkedAt: string,
): Omit<QuotaSnapshot, 'id' | 'label'> {
  // 1. 解析接口响应，映射为 windows（已用百分比 0–100）和/或 balance（余额型）
  const data = payload as Record<string, unknown>
  const used = num(data['used']) ?? 0
  const limit = num(data['limit']) ?? 0
  const usedPercent = limit > 0 ? clampPercent((used / limit) * 100) : 0

  return {
    platform: 'example',
    status: 'ok',
    checkedAt,
    windows: [{ kind: 'monthly', usedPercent }],
  }
}

async function runCollect(account: AccountConfig, ctx: ProviderContext): Promise<QuotaSnapshot> {
  try {
    let payload = ctx.readFixture()
    if (!payload) {
      const token = ctx.requireEnv('Example 平台 API Key')
      const res = await ctx.fetch(ENDPOINT, {
        headers: { authorization: `Bearer ${token}` },
      })
      if (!res.ok) {
        throw new Error(`Example HTTP ${res.status}`)
      }
      payload = await res.json()
    }

    return {
      id: account.id,
      label: account.label,
      ...parseExampleResponse(payload, ctx.checkedAt),
    }
  } catch (err) {
    return ctx.errorSnapshot(err)
  }
}

export default defineProvider({
  collect: runCollect,
})
```

### 关键约束

1. **`usedPercent` 语义**：必须是 **0–100 的已用百分比**（若上游返回剩余百分比，需 `clampPercent(100 - remainingPercent)`）。
2. **`windows[].kind` 与 `windows[].label`**：
   - `kind` 仅限 `'session' | 'weekly' | 'monthly' | 'period'`。
   - **必须填写清晰的 `label`**：前端默认按 `kind` 显示为通用词（`会话 / 本周 / 本月 / 周期`），容易产生歧义（如 `5h` 与 `session`、`免费模型额度` 与 `period`）。每个窗口都应提供明确的人类可读 `label`，例如 `'5小时额度'`、`'周额度'`、`'订阅周额度'`、`'免费模型额度'`。
3. **余额型平台**：无固定上限时，可返回 `windows: []` 并填写 `balance: { value: number, currency: string }`（有固定窗口的平台也可同时附带 `balance`）。
4. **重置时间**：需要计算重置时间时使用 `ctx.resolveResetsAt('midnight')` / `ctx.resolveResetsAt('+5h')` / ISO 字符串。
5. **凭据安全**：永远只读 `ctx.requireEnv()` 或 `process.env[...]`，严禁把密钥写入 `plugin.json`、`index.ts`、`config.yaml` 或日志。
6. **失败降级**：用 `try / catch` 捕获异常并返回 `ctx.errorSnapshot(err)`，单账号故障不影响其他账号返回 HTTP 200。
7. **离线 fixture**：优先通过 `ctx.readFixture()` 支持 `account.fixture`，方便无网络单测与调试。

---

## 4. 在服务端启用与配置

在 `config.yaml` 的 `accounts:` 下增加账号：

```yaml
  - id: example-main
    label: Example · 主账号
    collector: example          # 必须等于 plugin.json 的 id
    credentialEnv: EXAMPLE_KEY  # 环境变量名（真实密钥放 .env）
    params:                     # 对应 plugin.json 的 params 定义
      modelFilter: pro
    disabled: false
```

在 `.env.example` 补充环境变量注释，在本地 `.env` 填入真实密钥（`.env` 不入库）。

---

## 5. 验证步骤

1. 类型检查：`npm run typecheck`
2. 单元测试：`npm test`（推荐在 `test/<provider-id>.test.ts` 用 mock `fetch` 与 fixture 覆盖解析、缺凭据报错、HTTP 401/403 处理及插件加载；若在仓库内置 `plugins/` 与 `config.yaml` 中新增了内置插件与账号，需同步更新 `test/plugins.test.ts` 与 `test/collectors.test.ts` 中的内置插件/账号列表断言）
3. 服务端热生效检查：
   - 若服务端已在运行，直接修改 `plugins/` 或 `config.yaml` 后，下次请求 `/api/quotas` 或 `/api/providers` 会自动感知并热重载；也可主动调用 `POST /api/reload` 立即重载并清缓存。
   - 检查 `GET /api/providers` 是否包含新插件元数据，检查 `GET /api/quotas?refresh=1` 是否正确返回该账号快照。
