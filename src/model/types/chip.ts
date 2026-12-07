// 数据层 schema：芯片 / 引脚 / remap / EXTI / 外设 / 中断 / DMA 的数据文件结构。
import type { ClockData } from './clock'

// ---------- 数据层 schema ----------

export type PinType = 'IO' | 'POWER' | 'NC'
export type PinSide = 'left' | 'right' | 'top' | 'bottom'
export type SpecialKind = 'nrst' | 'boot' | 'swd' | 'osc' | null
export type RemapModel = 'afio_v1' | 'afio_v2' | 'per_pin_af'

export interface PinRemapEntry {
  signal: string
  /** 复用档位：remapModel=per_pin_af 时为该引脚的 AF 号（0..15），否则为 PCFR 分组号 */
  remap: number
}

export interface ChipPin {
  number: number
  name: string
  type: PinType
  side: PinSide
  aliases?: string[]
  special?: SpecialKind
  ft?: boolean // 5V 容忍
  adc?: string[] // 可用 ADC 通道（原始通道名 ADC_INn）
  /** HAL 未实现该引脚的驱动能力（如 ch58x-hal 的 PB17 无 Pin impl）；填写原因，配置即报 HAL_PIN_UNSUPPORTED */
  halUnsupported?: string
}

/** 多核芯片的单核描述（单核芯片不填 ChipData.cores） */
export interface ChipCore {
  id: string // 'v3f' / 'v5f'
  label: string
  /** 该核的 ch32-hal Cargo feature（完整小写型号 + 核后缀） */
  halFeature: string
  target: string
  /** 启动核：reset 后首先运行、负责 RCC/GPIO 等共享初始化 */
  mainCore?: boolean
}

export interface ChipData {
  chip: string
  family: string
  core: string
  /** 多核芯片的核列表；存在时代码生成产出 workspace（每个核一个 crate） */
  cores?: ChipCore[]
  package: string
  packageKind: 'dual' | 'quad'
  pinsPerSide: number
  flash: string
  sram: string
  deviceId: string
  halFeature: string // ch32-hal Cargo feature（完整小写型号）
  /** HAL 后端 crate：缺省 'ch32-hal'；CH582M 为 'ch5xx-hal'。ch58x-hal 可选后端已移除，显式未知值由生成器报错。 */
  halBackend?: string
  target: string
  nightly: boolean
  /** 自定义 target JSON 内容（M14，如 V307 的 ilp32f spec）：存在且 nightly 时输出 <target>.json 并启用 build-std */
  targetSpec?: Record<string, unknown>
  remapModel: RemapModel
  /** 该芯片 target 不支持的特性（如 embassy），数据驱动拦截 */
  unsupportedFeatures?: string[]
  source: string
  /** WCH 产品页（数据手册/文档入口）；缺省时 UI 回退到 https://www.wch.cn/ */
  docUrl?: string
  pins: ChipPin[]
}

export interface RemapEntry {
  pin: string
  signal: string
  remap: number
}

export interface RemapData {
  chip: string
  entries: RemapEntry[]
  notes?: string
}

export interface ExtiEntry {
  pin: string
  channel: number
  irq: string
}

export interface ExtiData {
  chip?: string
  entries: ExtiEntry[]
}

export interface ParamSpec {
  default: string | number | boolean
  options?: (string | number)[]
  min?: number
  max?: number
  kind?: 'number' | 'select' | 'boolean'
  /** number 参数是否必须为整数（M20.3 片内实例参数校验）。 */
  integer?: boolean
  label?: string
}

export interface UsartRemapPins {
  remap: number
  tx: string
  rx: string
  cts?: string
  rts?: string
  ck?: string
}

export interface UsartInstance {
  id: string
  remaps: UsartRemapPins[]
  params: Record<string, ParamSpec>
}

export interface SpiRemapPins {
  remap: number
  sck: string
  mosi: string
  miso: string
  nss?: string
}

export interface SpiInstance {
  id: string
  remaps: SpiRemapPins[]
  params: Record<string, ParamSpec>
}

export interface I2cRemapPins {
  remap: number
  scl: string
  sda: string
}

export interface I2cInstance {
  id: string
  remaps: I2cRemapPins[]
  params: Record<string, ParamSpec>
}

export interface AdcChannel {
  channel: string // 'ADC_IN0'
  pin: string
}

export interface AdcInstance {
  id: string
  channels: AdcChannel[]
  params: Record<string, ParamSpec>
}

/** M20.3：片内外设实例（无 AF/ANALOG 引脚；按 driver 激活生成插件，如 IWDG）。 */
export interface OnChipPeripheralInstance {
  id: string
  /** 生成插件驱动标识（如 'iwdg'）。 */
  driver: string
  /** 时钟源引用（clock.json sources id，如 'LSI'）。 */
  clockSource: string
  params: Record<string, ParamSpec>
}

export interface PeripheralsData {
  chip: string
  /** ADC 驱动 API 形态：缺省 convert（v1/v3）；v4x7 为 Adc::new -> Result + blocking_read（H4/V4x7） */
  adcApi?: 'convert' | 'v4x7'
  usart: UsartInstance[]
  spi: SpiInstance[]
  i2c: I2cInstance[]
  adc: AdcInstance[]
  /** M20.3：片内外设实例（可选；如 V203 IWDG）。 */
  onChip?: OnChipPeripheralInstance[]
  /** M19：片上 BLE 外设能力（无 AF 引脚分配；仅声明实例、后端与占用资源）。 */
  ble?: BleCapability
}

/**
 * M19.5：数据驱动的 BLE 外设实例与资源声明。
 * ble 能力存在即表示具备 wchble + Trouble 接入（唯一协议栈，无后端列表）；
 * 导出依赖芯片默认 HAL 后端（chip.halBackend，如 ch5xx-hal），legacy 后端不支持 BLE。
 */
export interface BleCapability {
  /** 外设实例 id（Peripherals 列表/工作区使用），如 "BLE" */
  instance: string
  /** 分类标签，缺省 Wireless */
  category?: string
  /** 支持的 GAP 角色（与 BleConfig.role 枚举一致） */
  roles: string[]
  /** 占用的中断（如 BLEB/BLEL），用于冲突与资源展示 */
  interrupts: string[]
  /** 占用的 LLE 计时器（如 TMR0/TMR1/TMR2） */
  timers?: string[]
  /** 占用的 DMA/内存资源说明 */
  dma?: string[]
  /** 运行前置条件（wchble 导出要求外部 32.768kHz 晶振） */
  requires?: { lse?: boolean }
  /** 已验证的系统时钟预设与板级诊断串口。 */
  clockPreset?: string
  console?: { peripheral: string; pin: string }
  notes?: string
}

export interface IrqEntry {
  name: string
  number: number
  comment?: string
}

export interface InterruptsData {
  chip?: string
  irqs: IrqEntry[]
}

export interface DmaRequest {
  request: string
  channel: number
}

export interface DmaData {
  chip?: string
  requests: DmaRequest[]
  /** 语义说明（如 H4 的 channel 是 DMAMUX 请求号，非固定通道） */
  notes?: string
}

export interface DeviceData {
  chip: ChipData
  remap: RemapData
  exti: ExtiData
  clock: ClockData
  peripherals: PeripheralsData
  interrupts: InterruptsData
  dma?: DmaData
}