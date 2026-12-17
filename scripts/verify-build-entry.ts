// verify-build 内层：在 vite-node 下运行浏览器同一份生成逻辑，输出工程到临时目录。
// 由 scripts/verify-build.mjs 调用：npx vite-node scripts/verify-build-entry.ts -- --chip CH32V003F4P6 --out <dir>
import fs from 'node:fs'
import JSZip from 'jszip'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { defaultClock, presetToConfig } from '@/model/clock'
import { DEFAULT_BLE_CONFIG, DEFAULT_SELECTION } from '@/model/types'
import type { PinAssignment, ProjectConfig } from '@/model/types'
import { HAL_REV } from '@/model/codegen/halRev'
import { listPeripheralDescriptors, planActivationPins } from '@/model/peripherals/descriptor'
import { selectedMode } from '@/model/peripherals/modes'
import { clockMatrix } from './clock-matrix'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function argOf(name: string, fallback: string): string {
  const i = process.argv.indexOf(name)
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

const chip = argOf('--chip', 'CH32V003F4P6')
const out = argOf('--out', '')
const embassy = process.argv.includes('--embassy')
// --ble：wchble + Trouble 生成路径（唯一 BLE 栈）；其它后端由生成器返回错误
const ble = process.argv.includes('--ble')
const clock32k = argOf('--clock32k', 'lse') === 'lsi' ? 'lsi' : 'lse'
const halDir = process.env.CH32_HAL_DIR ?? ''
// M20.0：默认与浏览器正式导出同源（public/vendor/*.zip）；仅显式环境变量才用本地 HAL 路径覆盖。
const ch5xxHalDir = process.env.CH5XX_HAL_DIR ?? ''
// ch5xx-hal 的 build.rs 读取 ../ch5xx-data/data（兄弟目录）；显式覆盖时缺省取其兄弟目录，
// vendor 树需一并复制（zip 内已同时含 ch5xx-hal/ 与 ch5xx-data/）。
const ch5xxDataDir = process.env.CH5XX_DATA_DIR ?? (ch5xxHalDir ? path.resolve(path.dirname(ch5xxHalDir), 'ch5xx-data') : '')

// M20.0 评审：显式覆盖必须立即诊断有效性，不允许静默退回 ZIP。
if (halDir && !fs.existsSync(path.join(halDir, 'Cargo.toml'))) {
  console.error(`[verify] CH32_HAL_DIR 无效：缺少 ${halDir}/Cargo.toml（取消设置则用 public/vendor/ch32-hal.zip）`)
  process.exit(2)
}
if (ch5xxHalDir && !fs.existsSync(path.join(ch5xxHalDir, 'Cargo.toml'))) {
  console.error(`[verify] CH5XX_HAL_DIR 无效：缺少 ${ch5xxHalDir}/Cargo.toml（取消设置则用 public/vendor/ch5xx-hal.zip）`)
  process.exit(2)
}
// CH5XX_DATA_DIR 语义：仅与 CH5XX_HAL_DIR 配套生效（缺省 ch5xx-data 已随 ch5xx-hal.zip 内嵌）。
if (process.env.CH5XX_DATA_DIR && !ch5xxHalDir) {
  console.error('[verify] CH5XX_DATA_DIR 需与 CH5XX_HAL_DIR 配套使用：缺省 ch5xx-data 已随 ch5xx-hal.zip 内嵌；单独更新数据请 npm run vendor:hal5xx 重新打包')
  process.exit(2)
}
if (ch5xxHalDir && !fs.existsSync(path.join(ch5xxDataDir, 'data'))) {
  console.error(`[verify] 缺少 ch5xx-data：${ch5xxDataDir}/data（ch5xx-hal build.rs 硬依赖；可用 CH5XX_DATA_DIR 显式指定）`)
  process.exit(2)
}
// CLI 固定 vendor ZIP 模式（path 依赖）：异于锁定 rev 的覆盖对依赖无真实效用，
// 只会污染 README/cube.json 的 rev 记录 → 明确报错（等于锁定 rev 时视为无操作放行）。
if (process.env.CH32_HAL_REV && process.env.CH32_HAL_REV !== HAL_REV) {
  console.error(`[verify] CH32_HAL_REV=${process.env.CH32_HAL_REV} 在 vendor 模式下无真实效用：HAL 源码由 public/vendor/ch32-hal.zip 锁定（rev ${HAL_REV}）。换 rev 请先 checkout 目标源码再 npm run vendor:hal -- --hal <dir> 重新打包；取消设置则用锁定 rev`)
  process.exit(2)
}

if (!out) {
  console.error('缺少 --out 参数')
  process.exit(1)
}

const data = getDeviceData(chip)
// M17：显式后端（verify-build.mjs 总会传；缺省按芯片数据，CH582 缺省 ch5xx-hal）
const backend = argOf('--hal-backend', data.chip.halBackend ?? 'ch32-hal')
// ch58x-hal 已随旧 SDK 退役：显式传入必须失败，不能静默换成其它后端。
if (backend === 'ch58x-hal') {
  console.error('ch58x-hal 后端已随旧 SDK 退役，请迁移到 ch5xx-hal（或芯片默认后端）')
  process.exit(2)
}
const isCh5xx = backend === 'ch5xx-hal'

// --ble：wchble + Trouble 生成路径（M19 19.4）；角色/时钟约束由生成期错误给出。

// ---- 按芯片数据自适应构造测试配置（不写死任何引脚名）----
const bleConsole = ble ? data.peripherals.ble?.console : undefined
const ioPins = data.chip.pins.filter((p) => p.type === 'IO' && !p.special && p.name !== bleConsole?.pin) // 排除 NRST/SWD/OSC 等特殊脚
const used = new Set<string>()
const pins: PinAssignment[] = []
const timerUpdate = process.argv.includes('--timer-update')
const timerEncoder = process.argv.includes('--timer-encoder')
const complementary = process.argv.includes('--timer-complementary')
const timerRemap = Number(argOf('--timer-remap', '0'))
if ([timerUpdate, timerEncoder, complementary].filter(Boolean).length > 1) throw new Error('定时器验证模式只能选一种')
if (process.argv.includes('--timer-remap') && (!complementary || !Number.isInteger(timerRemap))) {
  throw new Error('--timer-remap 需要指定 --timer-complementary 和整数映射编号')
}
const interrupts: NonNullable<ProjectConfig['interrupts']> = []
const periState: NonNullable<ProjectConfig['peripherals']> = {}

// 先分配可生成的片内 AF。阻塞档覆盖 PWM，保留异步档的 Embassy 系统时基。
if (!embassy && !ble && !isCh5xx) {
  for (const desc of listPeripheralDescriptors(data.peripherals)) {
    if (timerUpdate && desc.driver === 'timer' && desc.updateIrq && desc.modes.some(m => m.id === 'update')) {
      periState[desc.id] = { enabled: true, params: { opMode: 'update', frequencyHz: 1000 } }
      interrupts.push({ irq: desc.updateIrq, enabled: true, priority: 4 })
      continue
    }
    if (desc.kind !== 'onChip' || desc.pinModel !== 'af') continue
    const advanced = desc.modes.some(m => m.id === 'complementary')
    // 默认保留 MCO 覆盖，互补样例改用共享其引脚的高级定时器。
    if ((advanced && !complementary) || (complementary && desc.driver === 'mco')) continue
    const route = advanced ? desc.remaps.find(r => r.remap === timerRemap) : desc.remaps[0]
    if (!route) throw new Error(`${desc.id} 无匹配的 remap 档`)
    const params: Record<string, string | number> = {}
    if (advanced) {
      Object.assign(params, { opMode: 'complementary', pairs: 'CH1+CH2+CH3', deadTimeNs: 505, duty2Percent: 30, duty3Percent: 70 })
    } else if (timerEncoder && desc.modes.some(m => m.id === 'encoder')) {
      Object.assign(params, { opMode: 'encoder', encoderPull: 'Up', encoderFilter: 3 })
    }
    const roles = selectedMode(desc.modes, params)?.pins ?? desc.coreRoles
    const assignments = planActivationPins(desc.kind, desc.id, route.roles, roles)
    if (assignments.some(({ pin }) => used.has(pin))) {
      throw new Error(`验证配置的 ${desc.id} 引脚已被其他片内外设使用`)
    }
    for (const { pin, signal } of assignments) {
      used.add(pin)
      pins.push({ pin, mode: 'AF', function: signal, remap: route.remap, params: {} })
    }
    periState[desc.id] = {
      enabled: true, remap: route.remap,
      params,
    }
  }
}

if (timerEncoder && !Object.values(periState).some(p => p.params.opMode === 'encoder')) {
  throw new Error('--timer-encoder 需要带双相输入的定时器，请指定支持该模式的芯片并使用阻塞档')
}
if (timerUpdate && !interrupts.length) {
  throw new Error('--timer-update 需要带更新中断的定时器，请指定支持该模式的芯片并使用阻塞档')
}

// LED 输出：第一个可用的非特殊 IO 引脚
const ledPin = ioPins.find((p) => !used.has(p.name))
if (ledPin) {
  used.add(ledPin.name)
  pins.push({ pin: ledPin.name, label: 'LED_RUN', mode: 'OUTPUT', params: { outputType: 'PUSH_PULL', speed: 'HIGH', level: 'LOW' } })
}

// 按键输入 + EXTI：找一个有 EXTI 通道的非特殊 IO 引脚
const btnPin = ioPins.find((p) => !used.has(p.name) && data.exti.entries.some((e) => e.pin === p.name))
if (btnPin) {
  used.add(btnPin.name)
  pins.push({ pin: btnPin.name, label: 'BUTTON', mode: 'INPUT', params: { pull: 'UP', exti: { enabled: true, edge: 'FALLING' } } })
}

// USART：第一实例第一档 remap（引脚必须在芯片上且未被占用）
const usart = data.peripherals.usart.find((item) => item.id !== bleConsole?.peripheral)
if (usart) {
  const r = usart.remaps.find((x) => {
    const names = [x.tx, x.rx].filter(Boolean)
    return names.every((n) => ioPins.some((p) => p.name === n) && !used.has(n))
  })
  if (r) {
    used.add(r.tx)
    used.add(r.rx)
    pins.push({ pin: r.tx, mode: 'AF', function: `${usart.id}_TX`, remap: r.remap, params: {} })
    pins.push({ pin: r.rx, mode: 'AF', function: `${usart.id}_RX`, remap: r.remap, params: {} })
    periState[usart.id] = { enabled: true, params: { baudrate: 115200 }, remap: r.remap }
  }
}

// ADC：第一通道（引脚必须可用且未占用）
const adc = data.peripherals.adc[0]
if (adc) {
  const ch = adc.channels.find((c) => ioPins.some((p) => p.name === c.pin) && !used.has(c.pin))
  if (ch) {
    used.add(ch.pin)
    pins.push({ pin: ch.pin, mode: 'ANALOG', function: ch.channel, params: {} })
    periState[adc.id] = { enabled: true, params: {} }
  }
}

// SPI：第一实例第一档可用 remap（引脚必须在芯片上且未被占用）——M11 起覆盖 SPI 模板的 rustc 验证
const spi = data.peripherals.spi[0]
if (spi) {
  const r = spi.remaps.find((x) => {
    const names = [x.sck, x.mosi, x.miso].filter(Boolean)
    return names.every((n) => ioPins.some((p) => p.name === n) && !used.has(n))
  })
  if (r) {
    for (const [role, pinName] of [['sck', r.sck], ['mosi', r.mosi], ['miso', r.miso]] as const) {
      if (!pinName) continue
      used.add(pinName)
      pins.push({ pin: pinName, mode: 'AF', function: `${spi.id}_${role.toUpperCase()}`, remap: r.remap, params: {} })
    }
    periState[spi.id] = { enabled: true, params: {}, remap: r.remap }
  }
}

// I2C：第一实例第一档可用 remap（同上）
// M14：embassy 档异步 I2C 需要 TX/RX DMA 请求；上游 ch32-data 对个别芯片（如 V103）未定义
// I2C DMA 映射（ch32-hal build.rs 同源，HAL 亦无 TxDma<I2C> impl）→ 该组合上游不支持，
// 自动配置跳过 I2C（产品侧 derive.ts 会对用户显式启用给出 REMAP_UNDEFINED 明确报错）。
const i2cDmaReady = (id: string) =>
  !embassy || ['_TX', '_RX'].every((s) => (data.dma?.requests ?? []).some((r) => r.request === id + s))
// CH5xx I2C 的已支持时钟档与 wchble 系统时钟档互斥。
const i2c = ble && isCh5xx ? undefined : data.peripherals.i2c[0]
if (i2c && i2cDmaReady(i2c.id)) {
  const r = i2c.remaps.find((x) => {
    const names = [x.scl, x.sda].filter(Boolean)
    return names.every((n) => ioPins.some((p) => p.name === n) && !used.has(n))
  })
  if (r) {
    for (const [role, pinName] of [['scl', r.scl], ['sda', r.sda]] as const) {
      if (!pinName) continue
      used.add(pinName)
      pins.push({ pin: pinName, mode: 'AF', function: `${i2c.id}_${role.toUpperCase()}`, remap: r.remap, params: {} })
    }
    periState[i2c.id] = { enabled: true, params: {}, remap: r.remap }
  }
}

// 时钟：优先第一预设；ch5xx 的 I2C 要求 Fsys 2..36MHz（第一预设常为 60MHz），
// 启用 I2C 时改选 15..36MHz 的预设（32MHz = 480÷15），保证 I2C 模板进入编译验证。
const i2cSafePreset =
  isCh5xx && i2c
    ? data.clock.presets.find((p) => {
        const div = p.match.div
        if (typeof div !== 'number') return false
        const mhz = 480 / div
        return mhz >= 15 && mhz <= 36
      })
    : undefined
const blePreset = ble ? data.clock.presets.find((preset) => preset.id === data.peripherals.ble?.clockPreset) : undefined
const firstPreset = blePreset ?? i2cSafePreset ?? data.clock.presets[0]
const defaults = defaultClock(data.clock)
const clock = firstPreset ? presetToConfig(data.clock, firstPreset, defaults) : defaults

const config: ProjectConfig = {
  version: 1,
  chip,
  // 显式写入后端（仅非 ch32）：确保不会落入「历史工程 → legacy」的缺省分支
  ...(backend !== 'ch32-hal' ? { halBackend: backend } : {}),
  projectName: 'verify-build',
  pins,
  naming: { prefix: '' },
  clock,
  peripherals: periState,
  ...(timerUpdate ? { interrupts } : {}),
  features: { embassy: embassy || ble, debugPrint: true, ...(ble ? { ble: true } : {}) },
  hal: { rev: HAL_REV },
  // --ble：features.ble=true + 可覆盖的设备名/地址/UUID（默认值用于快速回归）
  ...(ble
    ? {
        ble: {
          ...DEFAULT_BLE_CONFIG,
          clock32k,
          deviceName: argOf('--ble-name', 'cube-ble-582'),
          macSource: 'custom' as const,
          mac: argOf('--ble-mac', 'C2:11:22:33:44:55'),
          serviceUuid16: Number.parseInt(argOf('--ble-service', '0x1234'), 16),
          notifyUuid16: Number.parseInt(argOf('--ble-notify', '0x1235'), 16),
          writeUuid16: Number.parseInt(argOf('--ble-write', '0x1236'), 16),
        },
      }
    : {}),
}

// 与正式导出同一份缺省选择（vendorHal=true）：vendor 派发由选择 + 后端推导，不嗅探 Cargo.toml 文本。
const selection = { ...DEFAULT_SELECTION }
const result = generateProject(config, data, selection)
if (complementary && !result.errors.length && !result.files.some(f => f.path.endsWith('/generated/complementary_pwm.rs'))) {
  throw new Error('互补 PWM 验证工程缺少 complementary_pwm.rs，请指定支持该模式的芯片和阻塞档')
}
if (timerEncoder && !result.errors.length && !result.files.some(f => f.path.endsWith('/generated/encoder.rs'))) {
  throw new Error('编码器验证工程缺少 encoder.rs')
}
if (timerUpdate && !result.errors.length && !result.files.some(f => f.path.endsWith('/generated/timer.rs'))) {
  throw new Error('更新中断验证工程缺少 timer.rs')
}
if (result.errors.length > 0) {
  console.error('生成期错误：')
  for (const e of result.errors) console.error(`  [${e.code}] ${e.message}`)
  process.exit(2)
}

fs.mkdirSync(out, { recursive: true })
for (const f of result.files) {
  const dest = path.join(out, f.path)
  fs.mkdirSync(path.dirname(dest), { recursive: true })
  fs.writeFileSync(dest, f.content)
}

if (process.argv.includes('--clock-matrix')) {
  const clockFile = result.files.find((file) => file.path.endsWith('src/generated/clock.rs'))
  if (!clockFile) throw new Error('时钟矩阵缺少 clock.rs 入口')

  const recipes = new Map<string, string>()
  let rejected = 0
  const cases = clockMatrix(data.clock)
  for (const [index, clock] of cases.entries()) {
    const candidate = generateProject({
      ...config, clock, pins: [], peripherals: {}, features: { embassy: false, debugPrint: false },
    }, data)
    if (candidate.errors.length) {
      if (candidate.errors.some((e) => !e.code.includes('CLOCK'))) {
        throw new Error(`时钟用例 ${index} 遇到非时钟错误：${JSON.stringify(candidate.errors)}`)
      }
      rejected++
      continue
    }
    const rust = candidate.files.find((file) => file.path === clockFile.path)?.content
    if (!rust) throw new Error(`时钟用例 ${index} 未生成 Clock 模块`)
    // 注释中的频率不影响 API 编译，只去重实际配方。
    recipes.set(rust.replace(/^\s*\/\/.*$/gm, '').trim(), rust)
  }

  const clkDir = path.dirname(clockFile.path)
  const probe = path.join(out, clkDir, 'clock_matrix.rs')
  const modules: string[] = []
  for (const [index, rust] of [...recipes.values()].entries()) {
    fs.writeFileSync(path.join(out, clkDir, `clock_case_${index}.rs`), rust)
    modules.push(`#[path = "clock_case_${index}.rs"] mod case_${index};`)
  }

  const adcClock = data.clock.peripheralClocks?.adc
  const raw = adcClock?.clkDiv
  const knob = adcClock?.knob
  const adcCases: ProjectConfig[] = []
  if (raw?.programmable) {
    for (let value = 0; value < 2 ** raw.bits; value++) {
      adcCases.push({ ...config, clock: { ...clock, adcClkDiv: value } })
    }
  } else if (knob && adc && periState[adc.id]) {
    for (const value of adc.params[knob]?.options ?? []) {
      adcCases.push({ ...config, peripherals: {
        ...periState, [adc.id]: { ...periState[adc.id], params: { ...periState[adc.id].params, [knob]: value } },
      } })
    }
  }
  for (const [index, adcCase] of adcCases.entries()) {
    const candidate = generateProject(adcCase, data)
    if (candidate.errors.length) throw new Error(`ADC 时钟用例 ${index}：${JSON.stringify(candidate.errors)}`)
    const adcFile = candidate.files.find((file) => file.path === path.join(clkDir, 'adc.rs'))
    if (!adcFile) throw new Error(`ADC 时钟用例 ${index} 未生成 ADC 模块`)
    fs.writeFileSync(path.join(out, clkDir, `adc_clock_case_${index}.rs`), adcFile.content)
    modules.push(`#[path = "adc_clock_case_${index}.rs"] mod adc_${index};`)
  }
  fs.writeFileSync(probe, modules.join('\n'))
  fs.appendFileSync(path.join(out, clkDir, 'mod.rs'), '\n#[allow(dead_code)] mod clock_matrix;\n')
  console.log(`[verify] 时钟矩阵：${cases.length} 档，${rejected} 拦截，${recipes.size} 个不同 Rust 配方`)
  if (adcCases.length) console.log(`[verify] ADC 采样时钟：${adcCases.length} 档`)
}

/** 解出 public/vendor/<zipName> 到 vendor/；HAL/BLE ZIP 均复用此路径校验（M20.0 与浏览器导出同源）。 */
async function extractVendorZip(zipName: string, prefixes: string[], hint: string): Promise<void> {
  const zipPath = path.join(root, 'public/vendor', zipName)
  if (!fs.existsSync(zipPath)) {
    console.error(`[verify] 缺少 ${zipPath}（先运行 npm run ${hint}）`)
    process.exit(1)
  }
  const zip = await JSZip.loadAsync(fs.readFileSync(zipPath))
  let n = 0
  for (const entry of Object.values(zip.files).filter((f) => !f.dir)) {
    const safe = !path.isAbsolute(entry.name) && !entry.name.split('/').includes('..')
    if (!safe || !prefixes.some((prefix) => entry.name.startsWith(prefix))) {
      console.error(`[verify] ZIP 条目越界：${entry.name}`)
      process.exit(1)
    }
    const target = path.join(out, 'vendor', entry.name)
    fs.mkdirSync(path.dirname(target), { recursive: true })
    fs.writeFileSync(target, await entry.async('nodebuffer'))
    n++
  }
  console.log(`[verify] vendor/${zipName.replace('.zip', '')}：${n} 个文件 ← public/vendor/${zipName}`)
}

// vendor 派发（与浏览器 prepareExport 同源）：selection.vendorHal + 后端定 HAL zip，BLE 定 BLE zip。
// 显式路径覆盖已在文件头部校验有效，此处直接复制；不再嗅探生成物文本。
const copyOverride = (src: string, dest: string): void => {
  fs.cpSync(src, path.join(out, dest), {
    recursive: true,
    // 按相对路径段精确比较：只排除 .git/target 目录本身，不误伤 .gitignore 等合法文件/父目录
    filter: (s) => !path.relative(src, s).split(path.sep).some((seg) => seg === '.git' || seg === 'target'),
  })
  console.log(`[verify] ${dest} ← ${src}（显式覆盖）`)
}
if (selection.vendorHal) {
  if (isCh5xx && ch5xxHalDir) {
    copyOverride(ch5xxHalDir, 'vendor/ch5xx-hal')
    copyOverride(ch5xxDataDir, 'vendor/ch5xx-data') // HAL build.rs 兄弟目录硬依赖 ../ch5xx-data/data
  } else if (isCh5xx) {
    // zip 内同时含 ch5xx-hal/ 与 ch5xx-data/
    await extractVendorZip('ch5xx-hal.zip', ['ch5xx-hal/', 'ch5xx-data/'], 'vendor:hal5xx')
  } else if (halDir) {
    copyOverride(halDir, 'vendor/ch32-hal')
  } else {
    await extractVendorZip('ch32-hal.zip', ['ch32-hal/'], 'vendor:hal')
  }
}
// M19 19.4：BLE 工程内嵌 wchble + trouble-host，与浏览器导出共用 public/vendor/*.zip（先 npm run vendor:ble）。
if (ble) {
  await extractVendorZip('wchble.zip', ['wchble/'], 'vendor:ble')
  await extractVendorZip('trouble-host.zip', ['trouble-host/', 'host-macros/', 'm19-ecdh-job/'], 'vendor:ble')
}
console.log(`[verify] ${chip}: ${result.files.length} 个文件 → ${out}`)
