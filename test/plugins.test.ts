import assert from 'node:assert/strict'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { describe, it } from 'node:test'
import { loadAccounts } from '../src/config.js'
import { createPluginRegistry } from '../src/plugins.js'

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const KIT_PATH = path.join(REPO_ROOT, 'src', 'kit.ts')

describe('插件系统（plugins/ 自动发现、校验与热重载）', () => {
  it('默认目录自动发现 7 个内置插件并校验当前 config.yaml', async () => {
    const registry = await createPluginRegistry()
    const ids = registry
      .list()
      .map((p) => p.id)
      .sort()
    assert.deepEqual(ids, [
      'copilot',
      'kiro',
      'manual',
      'openrouter',
      'qiniu',
      'sensenova',
      'tokenharbor',
    ])

    const accounts = loadAccounts(undefined, { registry })
    assert.equal(accounts.length, 8)
  })

  it('放入新插件目录并 reload() 后立即可采集，且自动注入 platformName 与 monogram', async () => {
    const root = mkdtempSync(joinPath(tmpdir(), 'qh-plugins-'))
    try {
      const registry = await createPluginRegistry([root])
      assert.deepEqual(registry.list(), [])

      const pluginDir = path.join(root, 'acme')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({
          id: 'acme',
          name: 'Acme AI',
          monogram: 'AC',
          entry: 'index.mjs',
          params: {
            limit: { type: 'number', required: true, positive: true },
          },
        }),
      )
      writeFileSync(
        path.join(pluginDir, 'index.mjs'),
        `
        export default {
          async collect(account, ctx) {
            const limit = Number(account.params?.limit ?? 0)
            return {
              id: account.id,
              label: account.label,
              platform: 'acme',
              status: 'ok',
              checkedAt: ctx.checkedAt,
              windows: [{ kind: 'monthly', usedPercent: Math.min(100, (25 / limit) * 100) }],
            }
          }
        }
        `,
      )

      await registry.reload()
      assert.equal(registry.list().length, 1)
      assert.equal(registry.list()[0]?.name, 'Acme AI')

      const cfgPath = path.join(root, 'config.yaml')
      writeFileSync(
        cfgPath,
        [
          'accounts:',
          '  - id: acme-1',
          '    label: Acme 主账号',
          '    collector: acme',
          '    params:',
          '      limit: 100',
          '',
        ].join('\n'),
      )

      const accounts = loadAccounts(cfgPath, { registry })
      const snap = await registry.collect(accounts[0]!)
      assert.equal(snap.status, 'ok')
      assert.equal(snap.platform, 'acme')
      assert.equal(snap.platformName, 'Acme AI')
      assert.equal(snap.monogram, 'AC')
      assert.equal(snap.windows[0]?.usedPercent, 25)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('manifest params 校验拦截缺失或非法参数，同时兼容顶层旧参数写法', async () => {
    const root = mkdtempSync(joinPath(tmpdir(), 'qh-params-'))
    try {
      const pluginDir = path.join(root, 'custom')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({
          id: 'custom',
          name: 'Custom',
          monogram: 'C',
          entry: 'index.mjs',
          params: {
            quota: { type: 'number', required: true, positive: true },
          },
        }),
      )
      writeFileSync(
        path.join(pluginDir, 'index.mjs'),
        `export default { collect: (a, ctx) => ({ id: a.id, label: a.label, platform: 'custom', status: 'ok', checkedAt: ctx.checkedAt, windows: [] }) }`,
      )
      const registry = await createPluginRegistry([root])

      // 缺少必填 params.quota → 抛错
      const badCfg = path.join(root, 'bad.yaml')
      writeFileSync(badCfg, 'accounts:\n  - { id: c1, label: C1, collector: custom }\n')
      assert.throws(() => loadAccounts(badCfg, { registry }), /params\.quota/)

      // 顶层旧写法 quota: 50 → 自动并入 params 并通过校验
      const legacyCfg = path.join(root, 'legacy.yaml')
      writeFileSync(legacyCfg, 'accounts:\n  - { id: c2, label: C2, collector: custom, quota: 50 }\n')
      const loaded = loadAccounts(legacyCfg, { registry })
      assert.equal(loaded[0]?.params?.['quota'], 50)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('plugin.json 安全与格式校验：拒绝越权 entry 路径', async () => {
    const root = mkdtempSync(joinPath(tmpdir(), 'qh-bad-manifest-'))
    try {
      const pluginDir = path.join(root, 'evil')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({
          id: 'evil',
          name: 'Evil',
          monogram: 'E',
          entry: '../outside.ts',
        }),
      )
      await assert.rejects(() => createPluginRegistry([root]), /不能越出插件目录/)
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  })

  it('PLUGINS_DIR 可加载额外目录中的 TypeScript 插件（导入 src/kit.ts）', async () => {
    const root = mkdtempSync(joinPath(tmpdir(), 'qh-ext-ts-'))
    const saved = process.env['PLUGINS_DIR']
    try {
      const pluginDir = path.join(root, 'ts-demo')
      mkdirSync(pluginDir, { recursive: true })
      writeFileSync(
        path.join(pluginDir, 'plugin.json'),
        JSON.stringify({ id: 'ts-demo', name: 'TS Demo', monogram: 'TD' }),
      )
      writeFileSync(
        path.join(pluginDir, 'index.ts'),
        `
        import { defineProvider, clampPercent } from ${JSON.stringify(KIT_PATH)}
        export default defineProvider({
          collect(account, ctx) {
            return {
              id: account.id,
              label: account.label,
              platform: 'ts-demo',
              status: 'ok',
              checkedAt: ctx.checkedAt,
              windows: [{ kind: 'session', usedPercent: clampPercent(42) }],
            }
          }
        })
        `,
      )
      process.env['PLUGINS_DIR'] = root
      const registry = await createPluginRegistry()
      assert.ok(registry.get('ts-demo'))
      const snap = await registry.collect({ id: 'd1', label: 'Demo', collector: 'ts-demo' })
      assert.equal(snap.status, 'ok')
      assert.equal(snap.platformName, 'TS Demo')
      assert.equal(snap.monogram, 'TD')
      assert.equal(snap.windows[0]?.usedPercent, 42)
    } finally {
      if (saved !== undefined) process.env['PLUGINS_DIR'] = saved
      else delete process.env['PLUGINS_DIR']
      rmSync(root, { recursive: true, force: true })
    }
  })
})

function joinPath(a: string, b: string): string {
  return path.join(a, b)
}
