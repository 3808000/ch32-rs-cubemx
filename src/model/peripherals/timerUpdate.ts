// 更新事件只使用计数器和 NVIC 向量，不能隐式申请 PWM 引脚。
import type { DeviceData, ProjectConfig } from '@/model/types'
import { interruptIndex, irqKey } from '@/model/irq'
import { derivePeripheralUsage, type PeripheralUsage } from './index'
import { findPeripheralDescriptor, peripheralParamConflicts, type PeripheralDescriptor } from './descriptor'
import { fmtFreqHz, isTimerUpdate, timerClockHz, timerPeriod, timerRuntimeConflict } from './timer'

function timing(config: ProjectConfig, data: DeviceData, desc: PeripheralDescriptor, usage: PeripheralUsage) {
  const clock = timerClockHz(config, data, desc.clockSource)
  const frequency = usage.params.frequencyHz
  if (clock === null || typeof frequency !== 'number') return null
  const regs = timerPeriod(clock, frequency, desc.timerBits ?? 16, 'update')
  return regs && { clock, frequency, ...regs }
}

export function resolveTimerUpdate(
  config: ProjectConfig, data: DeviceData, desc: PeripheralDescriptor, usage: PeripheralUsage,
) {
  const { id, updateIrq } = desc
  const errors = peripheralParamConflicts(desc, usage.params)
  const conflict = timerRuntimeConflict(config, data, id)
  if (conflict) errors.push(conflict)

  if (usage.pins.length) {
    errors.push({
      code: 'TIMER_MODE_CONFLICT', level: 'error', peripheral: id, pins: usage.pins.map(p => p.pin),
      message: `${id} 更新中断模式不使用 AF，请先释放 ${usage.pins.map(p => p.pin).join('、')} 或切换为 PWM`,
    })
  }
  const irq = irqKey(updateIrq ?? '')
  const enabled = interruptIndex(config.interrupts, data.interrupts).get(irq)?.enabled
  if (!irq || !data.interrupts.irqs.some(i => irqKey(i.name) === irq)) {
    errors.push({
      code: 'IRQ_UNKNOWN', level: 'error', peripheral: id,
      message: `${id} 的更新中断未在器件中断表声明`,
    })
  } else if (enabled !== true) {
    errors.push({
      code: 'TIMER_IRQ_REQUIRED', level: 'error', peripheral: id,
      message: `请在 ${id} 参数页或 NVIC 中启用 ${updateIrq} 更新中断`,
    })
  }
  const regs = timing(config, data, desc, usage)
  if (!errors.some(e => e.parameter === 'frequencyHz') && !regs) {
    errors.push({
      code: 'PERIPHERAL_PARAM_INVALID', level: 'error', peripheral: id, parameter: 'frequencyHz',
      message: `peripherals.${id}.params.frequencyHz 无法由当前计数时钟分频得到，请检查频率和时钟源`,
    })
  }
  return { errors, plan: !errors.length && regs ? { ...regs, irq } : null }
}

export function timerUpdateReadouts(config: ProjectConfig, data: DeviceData, id: string) {
  const desc = findPeripheralDescriptor(data.peripherals, id)
  if (!desc || !isTimerUpdate(desc, config.peripherals?.[id]?.params ?? {})) return []
  const usage = derivePeripheralUsage(config, data).find(u => u.id === id)
  if (!usage) return []
  const regs = timing(config, data, desc, usage)
  if (!regs) return []
  return [
    { label: '计数时钟', value: fmtFreqHz(regs.clock) },
    { label: '更新频率', value: fmtFreqHz(regs.actualHz) },
    { label: '更新周期', value: `${Number((1e6 / regs.actualHz).toPrecision(6))} µs` },
    { label: 'PSC/ARR', value: `${regs.prescaler} / ${regs.reload}` },
  ]
}
