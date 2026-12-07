// 统一外设描述（M20.1）：把 peripherals.json 的 USART/SPI/I2C/ADC 实例归一为只读描述。
// 查找、模式、引脚角色、参数与资源（coreRoles）从同一模型得出；derivePeripheralUsage 与
// 外设冲突规则消费同一描述。纯模型层：只读 peripherals.json 数据，不引入 store/IO/components。
import type {
  AdcChannel,
  AdcInstance,
  I2cInstance,
  ParamSpec,
  PeripheralsData,
  SpiInstance,
  UsartInstance,
  OnChipPeripheralInstance,
  Conflict,
} from '@/model/types'
import { modesOf, type PeripheralMode } from './modes'

export type PeriKind = 'usart' | 'spi' | 'i2c' | 'adc' | 'onChip'

/** 各类别激活时自动分配的核心角色（ADC 不自动分配）。 */
export const CORE_ROLES: Record<PeriKind, string[]> = {
  usart: ['tx', 'rx'],
  spi: ['sck', 'mosi', 'miso'],
  i2c: ['scl', 'sda'],
  adc: [],
  onChip: [],
}

/** 数据层 remap 行里可能出现的角色键（用于规整为 role → pin）。 */
export const ROLE_KEYS: Record<PeriKind, string[]> = {
  usart: ['tx', 'rx', 'cts', 'rts', 'ck'],
  spi: ['sck', 'mosi', 'miso', 'nss'],
  i2c: ['scl', 'sda'],
  adc: [],
  onChip: [],
}

export interface RoleMap {
  remap: number
  roles: Record<string, string> // role → pin
}

/**
 * 统一外设描述：含原 InstanceInfo 的 id/kind/categoryLabel/remaps/params/channels/modes，
 * 附 coreRoles（该类别激活时自动分配的核心角色）。外设信号与资源语义沿原数据。
 */
export interface PeripheralDescriptor {
  id: string
  kind: PeriKind
  categoryLabel: string
  remaps: RoleMap[]
  params: Record<string, ParamSpec>
  channels: AdcChannel[]
  modes: PeripheralMode[]
  coreRoles: string[]
  /** 引脚模型：af（USART/SPI/I2C）/ analog（ADC）/ none（片内）。 */
  pinModel: 'af' | 'analog' | 'none'
  /** 分类键：connectivity / analog / system。 */
  categoryKey: 'connectivity' | 'analog' | 'system'
  /** 片内实例驱动标识（如 'iwdg'）；非片内为 undefined。 */
  driver?: string
  /** 片内实例时钟源引用（如 'LSI'）；非片内为 undefined。 */
  clockSource?: string
}

const KIND_CATEGORY_LABEL: Record<PeriKind, string> = {
  usart: 'Connectivity',
  spi: 'Connectivity',
  i2c: 'Connectivity',
  adc: 'Analog',
  onChip: 'System',
}

const KIND_PIN_MODEL: Record<PeriKind, 'af' | 'analog' | 'none'> = {
  usart: 'af',
  spi: 'af',
  i2c: 'af',
  adc: 'analog',
  onChip: 'none',
}

const KIND_CATEGORY_KEY: Record<PeriKind, 'connectivity' | 'analog' | 'system'> = {
  usart: 'connectivity',
  spi: 'connectivity',
  i2c: 'connectivity',
  adc: 'analog',
  onChip: 'system',
}

/** 把数据层的 remap 行（接口类型，无索引签名）规整为 role → pin 映射。 */
export function rolesOf(entry: object, keys: string[]): Record<string, string> {
  const rec = entry as Record<string, string | undefined>
  const out: Record<string, string> = {}
  for (const k of keys) if (rec[k]) out[k] = rec[k]
  return out
}

/** 单实例 → 描述。remap 行按类别角色键规整；ADC 无 remap、以 channels 表达资源。 */
function descriptorOf(kind: PeriKind, inst: PeripheralInstance): PeripheralDescriptor {
  const remapRows = 'remaps' in inst ? inst.remaps : []
  const channels = 'channels' in inst ? inst.channels : []
  return {
    id: inst.id,
    kind,
    categoryLabel: KIND_CATEGORY_LABEL[kind],
    remaps: remapRows.map((r) => ({ remap: r.remap, roles: rolesOf(r, ROLE_KEYS[kind]) })),
    params: inst.params,
    channels,
    modes: modesOf(inst),
    coreRoles: CORE_ROLES[kind],
    pinModel: KIND_PIN_MODEL[kind],
    categoryKey: KIND_CATEGORY_KEY[kind],
    driver: 'driver' in inst ? inst.driver : undefined,
    clockSource: 'clockSource' in inst ? inst.clockSource : undefined,
  }
}

type PeripheralInstance = UsartInstance | SpiInstance | I2cInstance | AdcInstance | OnChipPeripheralInstance

/** 类别顺序（list/find 共用，保证顺序一致）。 */
const INSTANCE_KINDS = ['usart', 'spi', 'i2c', 'adc', 'onChip'] as const

/** 列出全部可推导外设实例（USART/SPI/I2C/ADC，按此顺序）；定时器等不在范围。 */
export function listPeripheralDescriptors(data: PeripheralsData): PeripheralDescriptor[] {
  return INSTANCE_KINDS.flatMap((kind) => (data[kind] ?? []).map((i) => descriptorOf(kind, i)))
}

/** 按 id 先定位原始实例再归一（只为命中实例构建描述）；定时器等仅展示实例返回 null。 */
export function findPeripheralDescriptor(data: PeripheralsData, id: string): PeripheralDescriptor | null {
  for (const kind of INSTANCE_KINDS) {
    const inst = (data[kind] ?? []).find((i) => i.id === id)
    if (inst) return descriptorOf(kind, inst)
  }
  return null
}

export interface ActivationPin {
  role: string
  pin: string
  signal: string
}

/**
 * 激活外设时按当前 remap 档推导待分配的核心 AF 引脚（ADC 不自动分配）。
 * roleKeys 缺省按类别核心角色；传入 mode 的 pins 可只分配该 mode 需要的引脚。
 * 纯函数，便于单测；实际写入仍由调用方逐个走覆盖确认。
 */
export function planActivationPins(
  kind: PeriKind,
  id: string,
  roles: Record<string, string>,
  roleKeys: string[] = CORE_ROLES[kind],
): ActivationPin[] {
  if (kind === 'adc' || kind === 'onChip') return []
  const out: ActivationPin[] = []
  for (const role of roleKeys) {
    const pin = roles[role]
    if (pin) out.push({ role, pin, signal: `${id}_${role.toUpperCase()}` })
  }
  return out
}

function parameterIssue(spec: ParamSpec, value: unknown): string | undefined {
  if (spec.kind === 'number') {
    if (typeof value !== 'number' || !Number.isFinite(value)) return '必须为有限数值'
    if (spec.integer && !Number.isInteger(value)) return '必须为整数'
    if (spec.min !== undefined && value < spec.min) return `不得小于 ${spec.min}`
    if (spec.max !== undefined && value > spec.max) return `不得大于 ${spec.max}`
  } else if (spec.kind === 'select' && spec.options) {
    if (!spec.options.some((option) => option === value)) return '不在可选范围内'
  } else if (spec.kind === 'boolean' && typeof value !== 'boolean') {
    return '必须为布尔值'
  }
}

/** 配置界面和生成入口共用这组按 ParamSpec 得出的字段错误。 */
export function onChipParamConflicts(
  desc: PeripheralDescriptor,
  params: Record<string, string | number | boolean>,
): Conflict[] {
  const out: Conflict[] = []
  for (const [key, spec] of Object.entries(desc.params)) {
    const issue = parameterIssue(spec, Object.hasOwn(params, key) ? params[key] : spec.default)
    if (!issue) continue
    out.push({
      code: 'PERIPHERAL_PARAM_INVALID',
      level: 'error',
      message: `${desc.id} 参数「${spec.label ?? key}」${issue}`,
      peripheral: desc.id,
      parameter: key,
    })
  }
  return out
}
