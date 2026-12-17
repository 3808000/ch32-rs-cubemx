#!/usr/bin/env node
// 端到端编译验证：vite-node 跑浏览器同一份生成逻辑 → 临时目录 → cargo build。
// 用法：npm run verify:build [-- --chip CH582M] [--embassy] [--timer-update|--timer-encoder|--timer-complementary [--timer-remap 0|1]] [--ble [--clock32k lsi|lse]] [--hal-backend <id>] [--clock-matrix]
//   CH582 默认走 ch5xx-hal；旧 ch58x-hal（含 --legacy-hal）已随 SDK 退役，传入即报错退出。
// M20.0：vendor HAL 默认解包 public/vendor/*.zip（与浏览器正式导出同一份字节），
//        不自动取作者本机 reference 源码。
// 环境变量（仅显式设置时生效，由 entry 前置校验：无效立即报错，不静默退回 ZIP）：
//   CH32_HAL_DIR / CH5XX_HAL_DIR：本地 HAL 目录覆盖（复制进 vendor，加速）
//   CH5XX_DATA_DIR：需与 CH5XX_HAL_DIR 配套；缺省取其兄弟目录（build.rs 硬依赖）
//   CH32_HAL_REV：需等于锁定 rev（vendor 源码由 ZIP 锁定，异值无真实效用→报错）
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function argOf(name, fallback) {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

// 默认 6 芯片（H417 双核不在默认列表，--chip 显式指定）；M14 新增三芯片追加在既有顺序之后
const chips = argOf('--chip', 'CH32V003F4P6,CH32V203C8T6,CH582M,CH32V103C8T6,CH32X035C8T6,CH32V307VCT6').split(',')
const embassy = process.argv.includes('--embassy')
const ble = process.argv.includes('--ble')
const clock32k = argOf('--clock32k', 'lse')
if (!['lse', 'lsi'].includes(clock32k) || (process.argv.includes('--clock32k') && !ble)) {
  console.error('--clock32k 需与 --ble 一起使用，取值为 lse 或 lsi')
  process.exit(2)
}
// ch58x-hal 随旧 SDK 退役：显式使用旧路径必须立即失败，不能静默构建成 ch5xx 档。
const halBackendArg = argOf('--hal-backend', '')
if (process.argv.includes('--legacy-hal')) {
  console.error('--legacy-hal 已移除：ch58x-hal 后端随旧 SDK 退役，请迁移到默认 ch5xx-hal（删除该选项）')
  process.exit(2)
}
if (halBackendArg === 'ch58x-hal' || process.argv.includes('--hal-backend=ch58x-hal')) {
  console.error('--hal-backend ch58x-hal 已移除：请迁移到 ch5xx-hal（或芯片默认后端）')
  process.exit(2)
}
// HAL 路径/rev 覆盖直接经 env 继承传给 entry，由其在生成前统一校验（无效即 exit 2）。

// cargo 1.98 会直接读取 git 全局的 http.proxy（不走 GIT_CONFIG_GLOBAL 覆盖）；
// 本机代理可能并未运行——代理挂了时用「临时 HOME + 空 .gitconfig + CARGO_HOME 指回原位」
// 中和该回退，同时保留依赖缓存。
const env = { ...process.env }
const realHome = env.HOME ?? os.homedir()
{
  const proxy = env.HTTPS_PROXY ?? spawnSync('git', ['config', '--global', '--get', 'http.proxy'], { encoding: 'utf8' }).stdout.trim()
  if (proxy && proxyAlive(proxy)) {
    env.HTTPS_PROXY = proxy
    env.HTTP_PROXY = proxy
  } else if (proxy) {
    const cleanHome = path.join(os.tmpdir(), 'ch32-cubemx-clean-home')
    fs.mkdirSync(cleanHome, { recursive: true })
    fs.writeFileSync(path.join(cleanHome, '.gitconfig'), '[http]\n\tproxy = ""\n')
    env.HOME = cleanHome
    env.CARGO_HOME = env.CARGO_HOME ?? path.join(realHome, '.cargo')
    // rustup 默认 RUSTUP_HOME=$HOME/.rustup——不钉住会在隔离 HOME 里新建空白/残缺工具链家目录
    // （M11 事故：自动更新中断留下半套 stable，cargo 随机 crate 编译失败）。与 CARGO_HOME 同理指回原位。
    env.RUSTUP_HOME = env.RUSTUP_HOME ?? path.join(realHome, '.rustup')
    console.log(`[verify:build] 本机代理 ${proxy} 不可达 → 使用隔离 HOME（${cleanHome}）禁用 git 代理回退`)
  }
}

/** 探测代理 URL 对应的主机端口是否可连（curl 兜底，2s 超时；拒绝连接返回 false）。 */
function proxyAlive(proxyUrl) {
  try {
    const u = new URL(proxyUrl.startsWith('http') ? proxyUrl : `http://${proxyUrl}`)
    const probe = spawnSync('curl', ['-s', '-o', '/dev/null', '-m', '2', `http://${u.hostname}:${u.port || 80}`], { encoding: 'utf8' })
    return probe.status !== null && probe.status !== 7 // 7 = connection refused
  } catch {
    return false
  }
}
/** 读取 chip.json（缺失返回 null；生成阶段会先报未注册芯片）。 */
function chipInfo(chip) {
  try {
    return JSON.parse(fs.readFileSync(path.join(root, 'data/devices', chip.toLowerCase(), 'chip.json'), 'utf8'))
  } catch {
    return null
  }
}

/** 本次构建使用的 HAL 后端：显式参数 > chip.halBackend。 */
function backendOf(chip) {
  const info = chipInfo(chip)
  if (halBackendArg) return halBackendArg
  return info?.halBackend ?? 'ch32-hal'
}

let failed = 0
for (const chip of chips) {
  const backend = backendOf(chip)
  console.log(`\n[verify:build] === ${chip}（${backend}）===`)
  const chipEnv = { ...env }
  // 与实际导出一致，让 rustup 读取生成工程的 rust-toolchain.toml。
  delete chipEnv.RUSTUP_TOOLCHAIN
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), `ch32-cubemx-${chip.toLowerCase()}-`))

  // 1. vite-node 运行浏览器同一份生成逻辑
  const entryArgs = [path.join(root, 'node_modules/vite-node/vite-node.mjs'), path.join(root, 'scripts/verify-build-entry.ts'), '--chip', chip, '--out', tmp, '--hal-backend', backend]
  if (process.argv.includes('--clock-matrix')) entryArgs.push('--clock-matrix')
  if (embassy) entryArgs.push('--embassy')
  for (const flag of ['--timer-update', '--timer-encoder', '--timer-complementary']) {
    if (process.argv.includes(flag)) entryArgs.push(flag)
  }
  if (process.argv.includes('--timer-remap')) entryArgs.push('--timer-remap', argOf('--timer-remap', 'invalid'))
  if (ble) {
    entryArgs.push('--ble', '--clock32k', clock32k)
    for (const flag of ['--ble-name', '--ble-mac', '--ble-service', '--ble-notify', '--ble-write']) {
      const value = argOf(flag, '')
      if (value) entryArgs.push(flag, value)
    }
  }
  const gen = spawnSync(process.execPath, entryArgs, { cwd: root, env: chipEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
  process.stdout.write(gen.stdout ?? '')
  if (gen.status !== 0) {
    console.error(gen.stderr ?? '')
    console.error(`[verify:build] ${chip}: 生成失败`)
    failed++
    continue
  }

  // 2. cargo build（target/build-std 均由生成的 .cargo/config.toml 提供；
  //    V003 自定义 json target 已实测与 CLI --target 等效，无需芯片特判）
  // 双核芯片的生成结果是 Cargo workspace：根目录没有 target，必须走 xtask（逐个核在各自目录构建）
  const rootCargo = path.join(tmp, 'Cargo.toml')
  const isWorkspace = fs.existsSync(rootCargo) && /^\s*\[workspace\]/m.test(fs.readFileSync(rootCargo, 'utf8'))
  const args = isWorkspace ? ['xtask', 'build'] : ['build', '--release']
  if (ble) args.push('--locked')
  console.log(`[verify:build] cargo ${args.join(' ')}（首次需拉取依赖，可能数分钟）`)
  const build = spawnSync('cargo', args, { cwd: tmp, env: chipEnv, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 900000 })
  if (build.status !== 0) {
    console.error(build.stderr?.slice(-8000) ?? '')
    console.error(`[verify:build] ${chip}: cargo build 失败（工程保留在 ${tmp}）`)
    failed++
    continue
  }
  console.log(`[verify:build] ${chip}: ✓ cargo build 通过`)
  // 成功后清理临时目录
  fs.rmSync(tmp, { recursive: true, force: true })
}

console.log(`\n[verify:build] 完成：${chips.length - failed}/${chips.length} 通过`)
process.exit(failed ? 1 : 0)
