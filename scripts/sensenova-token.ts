// 注入商汤 refresh_token：先校验（会轮换一次），通过后才写入正式凭据文件。
//
//   npm run sensenova:token -- <refresh_token>
//
// refresh_token 从浏览器登录流程截获（scope 含 offline_access）。
// 校验失败不会覆盖已有凭据文件。
import { chmodSync, mkdirSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { refreshSenseNovaToken, senseNovaTokenFilePath } from '../plugins/sensenova/auth.js'

const token = (process.argv[2] ?? '').trim()
if (!token) {
  console.error('用法：npm run sensenova:token -- <refresh_token>')
  process.exit(1)
}

const finalPath = senseNovaTokenFilePath()
const stagingPath = resolve(dirname(finalPath), `.sensenova-token.seed-${process.pid}.json`)
mkdirSync(dirname(finalPath), { recursive: true })
writeFileSync(stagingPath, `${JSON.stringify({ refresh_token: token }, null, 2)}\n`, { mode: 0o600 })

// 让续期模块写到暂存文件，校验通过后再原子替换正式文件
process.env['SENSENOVA_TOKEN_FILE'] = stagingPath

try {
  const access = await refreshSenseNovaToken()
  if (!access) throw new Error('没有可用的 refresh_token')
  renameSync(stagingPath, finalPath)
  chmodSync(finalPath, 0o600)
  console.log(`✓ 续期成功，access_token ${access.length} 字符`)
  console.log(`✓ 凭据已写入 ${finalPath}（0600）`)
  console.log('  之后每 3 小时自动续期；两个商汤账号共用这一份。')
} catch (err) {
  rmSync(stagingPath, { force: true })
  console.error(`✗ 续期失败：${err instanceof Error ? err.message : String(err)}`)
  console.error('  已有凭据文件未被修改。请重新从浏览器登录流程截获 refresh_token。')
  process.exit(1)
}
