// 外设实例推导：从 AF/ANALOG 引脚配置 + 显式启用状态归并出外设使用情况。
// 契约：derivePeripheralUsage(config, data) → PeripheralUsage[]（codegen 与 UI 共用）。
import type { DeviceData, PeripheralState, ProjectConfig } from '@/model/types'
import { categoryOfPeripheral } from '@/model/device'
import { listPeripheralDescriptors, roleKeysOf } from './descriptor'

export interface PeripheralPinUsage {
  role: string // 'tx' | 'rx' | 'sck' | ... | 'ADC_IN0'
  pin: string
  signal: string
}

export interface PeripheralUsage {
  id: string
  category: 'usart' | 'spi' | 'i2c' | 'adc' | 'onChip'
  enabled: boolean
  remap: number | null
  pins: PeripheralPinUsage[]
  params: Record<string, string | number | boolean>
}

function mergeParams(defaults: Record<string, { default: string | number | boolean }>, override?: PeripheralState): Record<string, string | number | boolean> {
  const out: Record<string, string | number | boolean> = {}
  for (const [k, v] of Object.entries(defaults)) out[k] = v.default
  if (override?.params) Object.assign(out, override.params)
  return out
}

/** 从引脚配置推导各外设实例的启用状态、remap、引脚与参数（消费统一外设描述）。 */
export function derivePeripheralUsage(config: ProjectConfig, data: DeviceData): PeripheralUsage[] {
  const out: PeripheralUsage[] = []
  const pins = config.pins ?? []
  const periState = config.peripherals ?? {}
  // ADC 共享通道引脚按实例顺序单归属（先到先得）；描述顺序为 USART/SPI/I2C/ADC。
  const claimedAnalogPins = new Set<string>()

  for (const desc of listPeripheralDescriptors(data.peripherals)) {
    const state = periState[desc.id]

    // 无引脚片内实例（如 IWDG）：无引脚推导，仅显式启用；remap=null pins=[]。
    // M21：声明 remaps 的片内 AF 实例（如 TIM2 PWM / RCC MCO）落入下方通用 AF 推导。
    if (desc.kind === 'onChip' && desc.pinModel !== 'af') {
      out.push({ id: desc.id, category: 'onChip', enabled: !!state?.enabled, remap: null, pins: [], params: mergeParams(desc.params, state) })
      continue
    }

    // ADC：ANALOG 引脚推导。双 ADC 芯片（如 V203 的 ADC1/ADC2）多个实例可能共享同一通道引脚；
    // Rust 单例语义下一次只能被一个 Adc 结构持有，故按实例顺序单归属（先到先得）。
    if (desc.kind === 'adc') {
      const analog = pins.filter(
        (p) =>
          p.mode === 'ANALOG' &&
          p.function &&
          desc.channels.some((c) => c.channel === p.function) &&
          !claimedAnalogPins.has(p.pin),
      )
      const enabled = analog.length > 0 || !!state?.enabled
      const pinUsage: PeripheralPinUsage[] = analog.map((a) => {
        claimedAnalogPins.add(a.pin)
        return { role: a.function!, pin: a.pin, signal: a.function! }
      })
      out.push({ id: desc.id, category: 'adc', enabled, remap: null, pins: pinUsage, params: mergeParams(desc.params, state) })
      continue
    }

    // USART/SPI/I2C 及片内 AF 实例：AF 引脚推导，角色键由统一描述给出（信号前缀隔离）。
    const af = pins.filter((p) => p.mode === 'AF' && p.function?.startsWith(`${desc.id}_`))
    const enabled = af.length > 0 || !!state?.enabled
    const pinUsage: PeripheralPinUsage[] = []
    for (const role of roleKeysOf(desc)) {
      const sig = `${desc.id}_${role.toUpperCase()}`
      const a = af.find((x) => x.function === sig)
      if (a) pinUsage.push({ role, pin: a.pin, signal: sig })
    }
    // remap：显式指定 > 引脚公共档 > 第一档
    let remap: number | null = state?.remap ?? null
    if (remap === null && pinUsage.length > 0) {
      const sets = pinUsage.map((u) => new Set(desc.remaps.filter((x) => x.roles[u.role] === u.pin).map((x) => x.remap)))
      const common = sets.reduce((acc, s) => new Set([...acc].filter((x) => s.has(x))))
      remap = common.size > 0 ? Math.min(...common) : desc.remaps[0]?.remap ?? 0
    }
    if (remap === null) remap = desc.remaps[0]?.remap ?? 0
    out.push({ id: desc.id, category: desc.kind, enabled, remap, pins: pinUsage, params: mergeParams(desc.params, state) })
  }

  return out
}

/** 按类别过滤已启用实例 */
export function enabledUsage(usages: PeripheralUsage[], category: PeripheralUsage['category']): PeripheralUsage[] {
  return usages.filter((u) => u.category === category && u.enabled)
}

/** 该 usage 是否走异步 DMA（正向匹配 USART/SPI/I2C；ADC/片内等不走）。DmaPanel 与 derive 共用。 */
export function usesPeripheralDma(u: PeripheralUsage): boolean {
  return u.category === 'usart' || u.category === 'spi' || u.category === 'i2c'
}

export { categoryOfPeripheral }

/** 将生成器实际消费的启用状态和参数投影到时钟树。 */
export function peripheralClockState(usages: PeripheralUsage[]): Record<string, PeripheralState> {
  return Object.fromEntries(usages.map(({ id, enabled, params }) => [id, { enabled, params }]))
}
