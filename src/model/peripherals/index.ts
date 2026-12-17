// 外设实例推导：从 AF/ANALOG 引脚配置 + 显式启用状态归并出外设使用情况。
// 契约：derivePeripheralUsage(config, data) → PeripheralUsage[]（codegen 与 UI 共用）。
import type { Conflict, DeviceData, PeripheralState, ProjectConfig } from '@/model/types'
import { categoryOfPeripheral } from '@/model/device'
import { listPeripheralDescriptors } from './descriptor'
import { isTimerUpdate } from './timer'
import { selectedMode } from './modes'
import { resolvePeripheralRemap } from './remap'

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
  remapProblems?: Conflict[]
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

    // USART/SPI/I2C 及片内 AF 实例：统一走 remap 解析（候选档、引脚锁定、实例选择同源）。
    const resolved = resolvePeripheralRemap(config, data, desc)
    // 一个定时器只能运行一种模式。其他通道不能占着引脚却被生成器忽略。
    if (desc.driver === 'timer') {
      // remap 表可能只覆盖部分通道，手工选择的其余 AF 也要能定位和整组释放。
      for (const { pin, mode, function: signal } of pins) {
        if (mode !== 'AF' || !signal?.startsWith(desc.id + '_')) continue
        if (resolved.pins.some(p => p.pin === pin)) continue
        resolved.pins.push({ pin, signal, role: signal.slice(desc.id.length + 1).toLowerCase() })
      }
      if (state && isTimerUpdate(desc, state.params)) {
        out.push({
          id: desc.id, category: desc.kind, enabled: state.enabled || resolved.pins.length > 0,
          remap: null, pins: resolved.pins, params: mergeParams(desc.params, state),
        })
        continue
      }
      const roles = selectedMode(desc.modes, state?.params)?.pins ?? desc.coreRoles
      const extra = resolved.pins.filter(p => !roles.includes(p.role))
      if (extra.length) {
        resolved.remapProblems ??= []
        resolved.remapProblems.push({
          code: 'TIMER_MODE_CONFLICT', level: 'error', peripheral: desc.id, pins: extra.map(p => p.pin),
          message: `${desc.id} 当前模式不使用 ${extra.map(p => p.signal).join('、')}，请释放引脚或切换模式`,
        })
      }
    }
    const enabled = resolved.pins.length > 0 || !!state?.enabled
    out.push({ id: desc.id, category: desc.kind, enabled, ...resolved, params: mergeParams(desc.params, state) })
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
