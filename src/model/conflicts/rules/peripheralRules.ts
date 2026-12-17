// 用同一份实际用量检查显式启用与 AF 自动启用的实例。
import { findPeripheralDescriptor, peripheralParamConflicts, planActivationPins, roleKeysOf } from '@/model/peripherals/descriptor'
import { rolesForMode, selectedMode } from '@/model/peripherals/modes'
import { resolveEncoder } from '@/model/peripherals/encoder'
import { resolveComplementaryPwm } from '@/model/peripherals/complementaryPwm'
import { isComplementaryPwm, isTimerEncoder, isTimerPwm, isTimerUpdate } from '@/model/peripherals/timer'
import { resolveTimerUpdate } from '@/model/peripherals/timerUpdate'
import { isOnChipDriver } from '@/model/peripherals/onChipDrivers'
import type { ConflictContext } from './context'

export function runPeripheralRules(ctx: ConflictContext): void {
  const { config, usages, data, pins, peripherals, push } = ctx
  for (const usage of usages) {
    if (!usage.enabled) continue
    const { id } = usage
    const desc = findPeripheralDescriptor(data.peripherals, id)
    if (!desc) continue

    if (desc.kind === 'onChip' && !isOnChipDriver(desc.driver)) {
      push({
        code: 'PERIPHERAL_DRIVER_UNSUPPORTED', level: 'error', peripheral: id,
        message: `${id} 声明的片内外设驱动「${desc.driver}」未注册`,
      })
    }
    if (isTimerUpdate(desc, usage.params)) {
      resolveTimerUpdate(config, data, desc, usage).errors.forEach(push)
      continue
    }
    // PWM/MCO 在各自驱动内合并参数、引脚和时钟诊断。
    if (isTimerEncoder(desc, usage.params)) {
      resolveEncoder(config, data, desc, usage).errors.forEach(push)
    } else if (isComplementaryPwm(desc, usage.params)) {
      resolveComplementaryPwm(config, data, desc, usage).errors.forEach(push)
    } else if (desc.driver === 'timer' && !isTimerPwm(desc, usage.params)) {
      peripheralParamConflicts(desc, usage.params).forEach(push)
      continue
    } else if (desc.kind !== 'onChip' || desc.pinModel !== 'af') {
      peripheralParamConflicts(desc, usage.params).forEach(push)
      usage.remapProblems?.forEach(push)
    }

    if (!peripherals[id]?.enabled || desc.pinModel !== 'af') continue
    const assigned = new Set(usage.pins.map(p => p.role))
    if (desc.kind === 'usart') {
      if (!assigned.has('tx')) push({ code: 'USART_TX_MISSING', level: 'warning', message: `${id} 已启用但未分配 TX 引脚`, peripheral: id })
      if (!assigned.has('rx')) push({ code: 'USART_RX_MISSING', level: 'warning', message: `${id} 已启用但未分配 RX 引脚`, peripheral: id })
    }

    // 只检查尚未分配的角色，避免以预选行覆盖已有的独立 AF 选择。
    const row = desc.remaps.find(r => r.remap === usage.remap)
    if (!row) continue
    const roles = rolesForMode(selectedMode(desc.modes, usage.params), desc.coreRoles, roleKeysOf(desc))
    for (const need of planActivationPins(desc.kind, id, row.roles, roles)) {
      if (assigned.has(need.role)) continue
      const a = pins.find(x => x.pin === need.pin)
      if (!a) continue
      push({
        code: 'PIN_CONSUMED_TWICE', level: 'error',
        message: `${need.pin} 已被 ${a.mode}${a.function ? `/${a.function}` : ''} 占用，${id} 无法再取得该引脚（Rust 单例语义）`,
        pins: [need.pin], peripheral: id,
      })
    }
  }
}
