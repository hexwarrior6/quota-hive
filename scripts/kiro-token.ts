// 注入 Kiro 凭据：先校验（真实刷新一次，会换到有效 access_token），通过后才写入正式凭据文件。
//
//   npm run kiro:token -- '<sqlite 导出的整串 JSON>'
//
// JSON 来自 Windows/Mac 的 kiro-cli 本地库（auth_kv 表 key=kirocli:social:token），
// 含 access_token / refresh_token / profile_arn / provider / expires_at。
// refresh_token 实测不轮换，可长期复用；校验失败不会覆盖已有凭据文件。
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import {
  kiroTokenFilePath,
  refreshKiroToken,
  setKiroTokenFileForTest,
  type KiroTokenFile,
} from '../plugins/kiro/auth.js'

const arg = (process.argv[2] ?? '').trim()
if (!arg) {
  console.error('用法：npm run kiro:token -- \'<sqlite 导出的整串 JSON>\'')
  process.exit(1)
}

let parsed: Partial<KiroTokenFile>
try {
  parsed = JSON.parse(arg) as Partial<KiroTokenFile>
} catch {
  console.error('✗ 参数不是合法 JSON。请粘贴 sqlite3 导出的整串（记事本里 Ctrl+A 全选复制）。')
  process.exit(1)
}
if (typeof parsed.refresh_token !== 'string' || parsed.refresh_token.length === 0) {
  console.error('✗ JSON 里没有 refresh_token。确认复制的是完整一行（含 "refresh_token":"..."）。')
  process.exit(1)
}
if (typeof parsed.profile_arn !== 'string' || parsed.profile_arn.length === 0) {
  console.error('✗ JSON 里没有 profile_arn。确认复制的是完整一行（含 "profile_arn":"arn:aws:codewhisperer:..."）。')
  process.exit(1)
}

const finalPath = kiroTokenFilePath()
const stagingPath = resolve(dirname(finalPath), `.kiro-token.seed-${process.pid}.json`)
mkdirSync(dirname(finalPath), { recursive: true })
writeFileSync(
  stagingPath,
  `${JSON.stringify({ ...parsed, access_token: undefined, expires_at: undefined }, null, 2)}\n`,
  { mode: 0o600 },
)
// 让续期模块写到暂存文件，校验通过后再原子替换正式文件
setKiroTokenFileForTest(stagingPath)

try {
  const access = await refreshKiroToken()
  if (!access) throw new Error('没有可用的 refresh_token')
  renameSync(stagingPath, finalPath)
  chmodSync(finalPath, 0o600)
  console.log(`✓ 续期成功，access_token ${access.length} 字符`)
  console.log(`✓ 凭据已写入 ${finalPath}（0600）`)
  console.log(`  profile_arn: ${parsed.profile_arn}`)
  console.log('  refresh_token 不轮换，之后每小时自动续期；无需再登录。')
} catch (err) {
  rmSync(stagingPath, { force: true })
  console.error(`✗ 校验失败：${err instanceof Error ? err.message : String(err)}`)
  console.error('  已有凭据文件未被修改。请重新导出完整 JSON 再试。')
  process.exit(1)
} finally {
  setKiroTokenFileForTest(null)
}
