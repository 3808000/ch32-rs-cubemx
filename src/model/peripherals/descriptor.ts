// 将器件数据中的串行外设、ADC 与片内实例归一为外设描述，供配置、冲突检查和代码生成共用。
import type {
  AdcChannel,
  ParamSpec,
  PeripheralsData,
  Conflict,
} from '@/model/types'
import { filterParamsForMode, MODE_PARAM_KEY, modesOf, selectedMode, type PeripheralMode } from './modes'

export type PeriKind = 'usart' | 'spi' | 'i2c' | 'adc' | 'onChip'

export interface RoleMap {
  remap: number
  roles: Record<string, string> // role → pin
}

/** 外设的配置参数、工作模式、引脚和生成能力。 */
export interface PeripheralDescriptor {
  id: string
  kind: PeriKind
  categoryLabel: string
  remaps: RoleMap[]
  params: Record<string, ParamSpec>
  channels: AdcChannel[]
  modes: PeripheralMode[]
  coreRoles: string[]
  /** 引脚模型：af（USART/SPI/I2C 及声明 remaps 的片内实例）/ analog（ADC）/ none（无引脚片内）。 */
  pinModel: 'af' | 'analog' | 'none'
  /** 分类键：connectivity / analog / timers / system 等；片内实例可由数据 categoryKey 覆盖。 */
  categoryKey: string
  /** 片内实例驱动标识（如 'iwdg' / 'timer' / 'mco'）；非片内为 undefined。 */
  driver?: string
  /** 片内实例时钟源引用（如 'LSI' / 'APB1_TIMER'）；非片内为 undefined。 */
  clockSource?: string
  /** 定时器计数位宽（片内 PWM 实例声明；缺省 16）。 */
  timerBits?: 16 | 32
  /** 更新事件在本芯片中断表中的向量名。 */
  updateIrq?: string
}

export const PERI_KIND_META: Record<PeriKind, {
  pinModel: PeripheralDescriptor['pinModel']
  categoryKey: string
  coreRoles: string[]
  roleKeys: string[]
}> = {
  usart: {
    pinModel: 'af', categoryKey: 'connectivity',
    coreRoles: ['tx', 'rx'], roleKeys: ['tx', 'rx', 'cts', 'rts', 'ck'],
  },
  spi: {
    pinModel: 'af', categoryKey: 'connectivity',
    coreRoles: ['sck', 'mosi', 'miso'], roleKeys: ['sck', 'mosi', 'miso', 'nss'],
  },
  i2c: {
    pinModel: 'af', categoryKey: 'connectivity',
    coreRoles: ['scl', 'sda'], roleKeys: ['scl', 'sda'],
  },
  adc: { pinModel: 'analog', categoryKey: 'analog', coreRoles: [], roleKeys: [] },
  onChip: { pinModel: 'none', categoryKey: 'system', coreRoles: [], roleKeys: [] },
}

/** 分类键 → 展示标签；未知键首字母大写兜底（数据驱动，不写实例/芯片分支）。 */
const CATEGORY_LABELS: Record<string, string> = {
  connectivity: 'Connectivity',
  analog: 'Analog',
  timers: 'Timers',
  system: 'System',
  wireless: 'Wireless',
}

function categoryLabelOf(key: string): string {
  return CATEGORY_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1)
}

/** 把数据层的 remap 行（接口类型，无索引签名）规整为 role → pin 映射。 */
export function rolesOf(entry: object, keys: string[]): Record<string, string> {
  const rec = entry as Record<string, string | undefined>
  const out: Record<string, string> = {}
  for (const k of keys) if (rec[k]) out[k] = rec[k]
  return out
}

type PeripheralEntry = {
  [K in PeriKind]: { kind: K; instance: NonNullable<PeripheralsData[K]>[number] }
}[PeriKind]

/** 按固定顺序遍历器件实例，查找命中后可立即停止。 */
function* peripheralEntries(data: PeripheralsData): Generator<PeripheralEntry> {
  for (const instance of data.usart ?? []) yield { kind: 'usart', instance }
  for (const instance of data.spi ?? []) yield { kind: 'spi', instance }
  for (const instance of data.i2c ?? []) yield { kind: 'i2c', instance }
  for (const instance of data.adc ?? []) yield { kind: 'adc', instance }
  for (const instance of data.onChip ?? []) yield { kind: 'onChip', instance }
}

function descriptorOf(entry: PeripheralEntry): PeripheralDescriptor {
  const { kind, instance } = entry
  const meta = PERI_KIND_META[kind]
  const categoryKey = kind === 'onChip' ? instance.categoryKey ?? meta.categoryKey : meta.categoryKey
  const base = {
    id: instance.id,
    kind,
    categoryKey,
    categoryLabel: categoryLabelOf(categoryKey),
    params: instance.params,
    modes: modesOf(instance),
    coreRoles: meta.coreRoles,
    pinModel: meta.pinModel,
  }

  if (kind === 'onChip') {
    const remaps = (instance.remaps ?? []).map(({ remap, roles }) => ({ remap, roles: { ...roles } }))
    return {
      ...base,
      remaps,
      channels: [],
      coreRoles: instance.coreRoles ?? meta.coreRoles,
      pinModel: remaps.length ? 'af' : meta.pinModel,
      driver: instance.driver,
      clockSource: instance.clockSource,
      timerBits: instance.timerBits,
      updateIrq: instance.updateIrq,
    }
  }
  if (kind === 'adc') return { ...base, remaps: [], channels: instance.channels }
  const remaps = (instance.remaps ?? []).map((row) => ({ remap: row.remap, roles: rolesOf(row, meta.roleKeys) }))
  return { ...base, remaps, channels: [] }
}

/** 固定类别使用角色表。片内实例按 remap 行的声明顺序收集角色。 */
export function roleKeysOf(desc: PeripheralDescriptor): string[] {
  if (desc.kind !== 'onChip') return PERI_KIND_META[desc.kind].roleKeys
  return [...new Set(desc.remaps.flatMap(({ roles }) => Object.keys(roles)))]
}

export function listPeripheralDescriptors(data: PeripheralsData): PeripheralDescriptor[] {
  return Array.from(peripheralEntries(data), descriptorOf)
}

export function findPeripheralDescriptor(data: PeripheralsData, id: string): PeripheralDescriptor | null {
  for (const entry of peripheralEntries(data)) {
    if (entry.instance.id === id) return descriptorOf(entry)
  }
  return null
}

export interface ActivationPin {
  role: string
  pin: string
  signal: string
}

/**
 * 按 remap 档推导待分配的核心 AF 引脚。片内 AF 实例由调用方传入描述中的核心角色。
 * 实际写入由调用方逐个走覆盖确认。
 */
export function planActivationPins(
  kind: PeriKind,
  id: string,
  roles: Record<string, string>,
  roleKeys: string[] = PERI_KIND_META[kind].coreRoles,
): ActivationPin[] {
  if (kind === 'adc') return []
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
export function peripheralParamConflicts(
  desc: PeripheralDescriptor,
  params: Record<string, string | number | boolean>,
): Conflict[] {
  const out: Conflict[] = []
  const mode = params[MODE_PARAM_KEY]
  const active = selectedMode(desc.modes, params)
  for (const [key, spec] of filterParamsForMode(Object.entries(desc.params), active)) {
    // HAL 波特率和频率均以整数传入，旧器件表尚未显式标注 integer。
    const value = Object.hasOwn(params, key) ? params[key] : spec.default
    const issue = parameterIssue(spec, value) ?? (
      (key === 'baudrate' || key === 'frequency') && !Number.isInteger(value) ? '必须为整数' : undefined
    )
    if (!issue) continue
    out.push({
      code: 'PERIPHERAL_PARAM_INVALID',
      level: 'error',
      message: `peripherals.${desc.id}.params.${key} 参数「${spec.label ?? key}」${issue}`,
      peripheral: desc.id,
      parameter: key,
    })
  }
  if (mode !== undefined && !desc.modes.some(m => m.id === mode && m.codegen !== false)) {
    out.push({
      code: 'PERIPHERAL_PARAM_INVALID', level: 'error', peripheral: desc.id, parameter: MODE_PARAM_KEY,
      message: `peripherals.${desc.id}.params.${MODE_PARAM_KEY} 工作模式不存在或尚不支持生成`,
    })
  }
  return out
}
