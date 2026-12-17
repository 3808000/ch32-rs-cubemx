// ch5xx 生成上下文派生：引脚归类、外设 usage、生成期错误、时钟决策与字段命名。
// 契约：docs/CH5XX_BACKEND_CONTRACT.md D1/D2/D4/D5/D6；只做纯计算，不渲染模板、不写文件。
//
// ch5xx-hal 关键 API 事实（全部来自 reference/ch5xx-hal @ 875651b6）：
// - 时钟 API 是 `hal::rcc::Config`（预设为 `Config::PLL_60MHZ` 关联常量，**不存在** `rcc::presets::*` 模块）；
//   PLL 分频 6..=32（480MHz ÷ div），Fsys 15..80MHz；CH582 无 20MHz 预设 → 显式 Sys::Pll(24)。
// - UART：DL=round(Fsys/(8*baud))，HAL 拒绝 DL==0/>65535 与 >2% 误差 → 生成期 error。
// - SPI：只有全双工 new_blocking；MODE_1/2 与半双工（txonly/rxonly）HAL 均不支持 → 生成期 error；
//   freq==0/>Fsys/2/div>255 时 HAL timing() 返回 Err → 生成期 error。
// - I2C：Fsys 必须 2..=36MHz（CTRL2.FREQ 整 MHz）、freq≤400kHz，否则 HAL 返回 Err → 生成期 error。
// - ADC：SamplingClock/Gain 与旧枚举判别值同序（_3_2MHz→Divide1 … GAIN1_2→Div2）。
import type {
  Conflict,
  DeviceData,
  GeneratedFile,
  PinAssignment,
  ProjectConfig,
} from '@/model/types'
import { identWithPrefix, normalizeIdent, uniqueIdent } from '@/model/naming'
import { clockExportIssue, computeClock, matchPreset, mergeClockConfig, sysclkSourceDivider } from '@/model/clock'
import { enabledUsage, type PeripheralUsage } from '@/model/peripherals'
import type { GeneratedPeripheralField } from '../peripheralPlugins'

export type ModField = GeneratedPeripheralField

/** 单个生成区模块（usart/spi/i2c/adc）：文件 + 聚合字段。 */
export interface PeriModule {
  file: GeneratedFile
  module: string
  fields: ModField[]
}

/** ch5xx-hal 时钟配方：预设关联常量、PLL 分频或 HSE 分频。 */
export interface ClockPlan {
  error?: Conflict
  /** 命中预设时数据层 backends['ch5xx-hal'].presetConstMap 的原样语句（不含结尾分号） */
  presetConst?: string
  presetLabel?: string
  /** 非预设 PLL 的 480MHz VCO 分频（6..=32） */
  div?: number
  /** HSE 32MHz 分频（Sys::Divided）。 */
  hseDiv?: number
  sysclkMhz: number
  /** BLE 32K 时钟源：lse → enable_lse()（hal::init 后、ble::init 前） */
  clock32k?: 'lse' | 'lsi'
}

/** 引脚类型（仅用于类型别名/Generated 字段以外的具名位置）。 */
export function pinType(pin: string): string {
  return `hal::peripherals::${pin}`
}

/**
 * 驱动构造参数/字段的引脚所有权类型。
 * ch5xx-hal 的构造函数全部接收 `Peri<'d, T>`（embassy-hal-internal），而 `hal::Peripherals`
 * 的字段本身就是 `Peri<'static, peripherals::PAx>`——生成函数的形参必须是 Peri，
 * 不能写成具名单例（否则 p.PAx 传入时类型不匹配）。
 */
export function pinPeriType(pin: string): string {
  return `hal::Peri<'static, hal::peripherals::${pin}>`
}

/**
 * 数据层外设 id → ch5xx-hal 的 peripheral 单例名。
 * CH582 的 I2C 在 HAL/metapac 中叫 `I2C0`（数据层沿用 ch58x 的 `I2C`）；UART0-3/SPI0/ADC 同名。
 */
export function halInstance(id: string): string {
  return id === 'I2C' ? 'I2C0' : id
}

export function validPinFilter(data: DeviceData): (a: PinAssignment) => boolean {
  const valid = new Set(data.chip.pins.map((p) => p.name))
  return (a) => valid.has(a.pin)
}

/**
 * 可生成 GPIO 的引脚：INPUT/OUTPUT（AF 由外设构造器消费；ANALOG 归 ADC；RESERVED 跳过）。
 * ch5xx 的模拟引脚由 adc.rs 的 impl_channel 直接接管，**不生成 Input/Output**（D4）。
 */
export function gpioPins(config: ProjectConfig, data: DeviceData): PinAssignment[] {
  const valid = validPinFilter(data)
  return (config.pins ?? []).filter((a) => (a.mode === 'INPUT' || a.mode === 'OUTPUT') && valid(a))
}

export function gpioCount(config: ProjectConfig, data: DeviceData): number {
  return gpioPins(config, data).length
}

/** SPI0 的 NSS 引脚（若分配）：HAL 不消费 NSS，生成独立软件片选 Output（D4）。 */
export interface NssPin {
  pin: string
  field: string
  typeName: string
  initFn: string
}

export const CH5XX_SPI_ID = 'SPI0'

export function spiNssPin(config: ProjectConfig, usages: PeripheralUsage[]): NssPin | null {
  const u = enabledUsage(usages, 'spi').find((x) => x.id === CH5XX_SPI_ID)
  const nss = u?.pins.find((p) => p.role === 'nss')
  if (!u || !nss) return null
  const base = `${u.id.toLowerCase()}_nss`
  const assignment = (config.pins ?? []).find((a) => a.pin === nss.pin)
  const labelBase = assignment?.label ? normalizeIdent(assignment.label) : ''
  // NSS 字段位于 mod.rs 的 Generated 结构内，需避开固定字段与已启用外设字段
  const reserved = new Set<string>(['pins', 'exti', 'ble_console'])
  for (const cat of ['usart', 'spi', 'i2c', 'adc'] as const) {
    for (const usage of enabledUsage(usages, cat)) {
      reserved.add(usage.id.toLowerCase())
      if (cat === 'adc') for (const p of usage.pins) reserved.add(p.role.toLowerCase())
    }
  }
  return {
    pin: nss.pin,
    field: uniqueIdent(identWithPrefix(config, labelBase || base), reserved),
    typeName: `${u.id.charAt(0).toUpperCase()}${u.id.slice(1).toLowerCase()}Nss`,
    initFn: `init_${u.id.toLowerCase()}_nss`,
  }
}

/** remap 编号 → const 泛型实参（ch5xx 的 REMAP 是 u8：0/1）。 */
export function remapConst(remap: number | null | undefined): string {
  const n = typeof remap === 'number' && Number.isFinite(remap) ? Math.trunc(remap) : 0
  return String(Math.max(0, Math.min(255, n)))
}

// ---------- 参数映射（数据层字符串 → ch5xx-hal 枚举变体） ----------

export function dataBitsVariant(v: string | number | boolean | undefined): string {
  const s = String(v ?? 'DataBits8')
  return /^DataBits[5-8]$/.test(s) ? s : 'DataBits8'
}

export function stopBitsVariant(v: string | number | boolean | undefined): 'Stop1' | 'Stop2' {
  return String(v ?? 'STOP1').toUpperCase() === 'STOP2' ? 'Stop2' : 'Stop1'
}

export function parityVariant(v: string | number | boolean | undefined): 'None' | 'Even' | 'Odd' | 'Mark' | 'Space' {
  const s = String(v ?? 'ParityNone').replace(/^Parity/, '')
  return s === 'Even' || s === 'Odd' || s === 'Mark' || s === 'Space' ? s : 'None'
}

/** SPI 模式 → embedded-hal MODE_0/MODE_3（ch5xx 只支持这两个模式）。
 *  M17 主控修正：与生成期校验同源 spiModeNumber（显式 mode/clockPhase 优先），
 *  避免「校验放行 mode3 但渲染按极性出 MODE_0」的错码（S3 发现）。mode1/2 已由校验报错。 */
export function spiModeVariant(params: Record<string, string | number | boolean>): 'MODE_0' | 'MODE_3' {
  return spiModeNumber(params) === 3 ? 'MODE_3' : 'MODE_0'
}

/** 参数里显式 mode（MODE_1 / 1 / MODE_2…）或 clockPhase 组合 → 0..3；无信息时按极性。 */
export function spiModeNumber(params: Record<string, string | number | boolean>): number {
  const explicit = params.mode
  if (typeof explicit === 'number' && Number.isInteger(explicit) && explicit >= 0 && explicit <= 3) return explicit
  if (typeof explicit === 'string') {
    const m = /^MODE_([0-3])$/i.exec(explicit.trim())
    if (m) return Number(m[1])
  }
  const polarity = String(params.clockPolarity ?? 'IdleLow') === 'IdleHigh' ? 1 : 0
  const phase = String(params.clockPhase ?? 'CaptureOnFirstTransition')
  const second = phase === 'CaptureOnSecondTransition' || phase === '2' || phase === 'Second'
  return polarity * 2 + (second ? 1 : 0)
}

export function i2cDutyVariant(v: string | number | boolean | undefined): 'Ratio2to1' | 'Ratio16to9' {
  return String(v ?? 'Duty2_1') === 'Duty16_9' ? 'Ratio16to9' : 'Ratio2to1'
}

/** ADC SamplingClock（旧枚举判别值同序：_3_2MHz=0→Divide1、_8MHz=1→Divide2、_5_33MHz=2→Divide3、_4MHz=3→Divide4）。 */
export function sampleClockVariant(v: string | number | boolean | undefined): string {
  switch (String(v ?? '_3_2MHz')) {
    case '_8MHz':
      return 'Divide2'
    case '_5_33MHz':
      return 'Divide3'
    case '_4MHz':
      return 'Divide4'
    default:
      return 'Divide1'
  }
}

export function adcGainVariant(v: string | number | boolean | undefined): string {
  switch (String(v ?? 'GAIN1_2')) {
    case 'GAIN1_4':
      return 'Div4'
    case 'GAIN1':
      return 'Unity'
    case 'GAIN2':
      return 'X2'
    default:
      return 'Div2'
  }
}

// ---------- 时钟决策（D4/D5） ----------

export function resolveClock(config: ProjectConfig, data: DeviceData): ClockPlan {
  const spec = data.clock
  const cfg = mergeClockConfig(spec, config.clock)
  const { sysclkMhz } = computeClock(spec, cfg)
  const issue = clockExportIssue(spec, cfg, 'ch5xx-hal')
  if (issue) {
    return { error: { code: 'CLOCK_PRESET_UNAVAILABLE', level: issue.level, message: issue.message }, sysclkMhz }
  }

  if (cfg.source === 'HSE') return { hseDiv: sysclkSourceDivider(spec, cfg.source, cfg), sysclkMhz }

  const preset = matchPreset(spec, cfg)
  const presetConst = preset && spec.codegen.backends?.['ch5xx-hal']?.presetConstMap?.[preset.id]
  return {
    sysclkMhz,
    presetLabel: preset?.label,
    ...(presetConst ? { presetConst: presetConst.trim().replace(/;\s*$/, '') } : { div: cfg.pll?.div }),
  }
}

// ---------- 生成期错误（D5） ----------

/**
 * GPIO 开漏输出：ch5xx gpio::Output 只有推挽（Speed 是驱动电流，不是开漏）。
 * 独立于外设实例，保持在诊断序列最前。
 */
export function gpioOpenDrainErrors(config: ProjectConfig, data: DeviceData): Conflict[] {
  const out: Conflict[] = []
  const valid = validPinFilter(data)
  for (const a of config.pins ?? []) {
    if (!valid(a)) continue
    if (a.mode === 'OUTPUT' && a.params?.outputType === 'OPEN_DRAIN') {
      out.push({
        code: 'TARGET_FEATURE_UNSUPPORTED',
        level: 'error',
        message: `${a.pin} 配置为开漏输出（OPEN_DRAIN），但 ch5xx-hal 的 gpio::Output 只有推挽驱动（Speed::Low/High 表示 5/20mA），无法生成；请改为推挽输出`,
        pins: [a.pin],
      })
    }
  }
  return out
}

/** UART：peri + RX + TX 必填；DL=round(Fsys/(8*baud))，HAL 拒绝 0/超 16 位/误差>2%。 */
export function usartErrors(usages: PeripheralUsage[]): Conflict[] {
  const out: Conflict[] = []
  for (const u of enabledUsage(usages, 'usart')) {
    if (!u.pins.some((p) => p.role === 'tx')) {
      out.push({ code: 'USART_TX_MISSING', level: 'error', message: `${u.id} 已启用但未分配 TX 引脚，无法生成初始化代码`, peripheral: u.id })
    }
    if (!u.pins.some((p) => p.role === 'rx')) {
      out.push({ code: 'USART_RX_MISSING', level: 'error', message: `${u.id} 已启用但未分配 RX 引脚，无法生成初始化代码`, peripheral: u.id })
    }
  }
  return out
}

/** SPI：全双工 new_blocking 必需 SCK+MOSI+MISO；MODE_1/2 与半双工 HAL 明确不支持。 */
export function spiErrors(usages: PeripheralUsage[]): Conflict[] {
  const out: Conflict[] = []
  for (const u of enabledUsage(usages, 'spi')) {
    const hasSck = u.pins.some((p) => p.role === 'sck')
    const hasMosi = u.pins.some((p) => p.role === 'mosi')
    const hasMiso = u.pins.some((p) => p.role === 'miso')
    if (!hasSck) {
      out.push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${u.id} 已启用但缺 SCK 引脚，无法生成初始化代码`, peripheral: u.id })
    }
    if (!hasMosi || !hasMiso) {
      out.push({
        code: 'SPI_HALFDUPLEX_UNSUPPORTED',
        level: 'error',
        peripheral: u.id,
        message:
          `${u.id} 只分配了 ${hasMosi ? 'MOSI' : ''}${!hasMosi && hasMiso ? 'MISO' : ''}：` +
          'ch5xx-hal 只有全双工 Spi::new_blocking（无 txonly/rxonly 构造），请同时分配 MOSI 与 MISO',
      })
    }
    const mode = spiModeNumber(u.params)
    if (mode === 1 || mode === 2) {
      out.push({
        code: 'SPI_MODE_UNSUPPORTED',
        level: 'error',
        peripheral: u.id,
        message: `${u.id} 请求 SPI mode ${mode}；ch5xx-hal 控制器只实现 MODE_0/MODE_3（clock_mode() 对其它组合返回 ConfigError::Mode）`,
      })
    }
  }
  return out
}

/** I2C：SCL+SDA 必需；Fsys 2..36MHz、SCL≤400kHz（与 HAL timing() 一致）。 */
export function i2cErrors(usages: PeripheralUsage[]): Conflict[] {
  const out: Conflict[] = []
  for (const u of enabledUsage(usages, 'i2c')) {
    for (const role of ['scl', 'sda'] as const) {
      if (!u.pins.some((p) => p.role === role)) {
        out.push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${u.id} 已启用但缺 ${role.toUpperCase()} 引脚，无法生成初始化代码`, peripheral: u.id })
      }
    }
  }
  return out
}

// ---------- 警告（不阻止导出；供 README/报告展示） ----------

export interface FeatureWarningContext {
  usages?: PeripheralUsage[]
  /** BLE 日志串口是否可用（bleLogSerialAvailable）；undefined=不评估 */
  logSerial?: boolean
}

export function featureWarnings(config: ProjectConfig, _ctx: FeatureWarningContext = {}): Conflict[] {
  const out: Conflict[] = []
  if (config.features?.debugPrint) {
    out.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'warning',
      message:
        'ch5xx-hal 后端不支持 SDI 调试打印（ch32-hal 的 hal::debug::SDIPrint 仅 CH32V 系），已忽略 debugPrint 设置；CH58x 调试请使用 WCH MRS',
    })
  }
  if ((config.interrupts ?? []).length > 0) {
    out.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'warning',
      message: 'ch5xx 后端不生成 NVIC/中断绑定（工程骨架不含 bind_interrupts），工程中的中断配置（含未启用条目）已忽略',
    })
  }
  if ((config.dma ?? []).length > 0) {
    out.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'warning',
      message: 'ch5xx-hal 的 DMA 是 SPI0/ADC 外设本地引擎（无通用通道控制器），工程中的通用 DMA 配置已忽略',
    })
  }
  if ((config.pins ?? []).some((p) => p.params?.exti?.enabled)) {
    out.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'warning',
      message: 'ch5xx 不生成 EXTI 代码（GPIO 中断按端口聚合，data/exti.json 无 pin→通道映射）；请关闭引脚上的 EXTI 开关',
    })
  }
  return out
}
