// 编码器消费同一定时器的两个输入，计数由外部边沿驱动。
import type { Conflict, DeviceData, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from './index'
import { findPeripheralDescriptor, peripheralParamConflicts, type PeripheralDescriptor } from './descriptor'
import { isTimerEncoder, timerRuntimeConflict } from './timer'

interface EncoderPlan {
  ch1: string
  ch2: string
  remap: number
  pull: 'None' | 'Up' | 'Down'
  filter: number
}

export function resolveEncoder(
  config: ProjectConfig, data: DeviceData, desc: PeripheralDescriptor, usage: PeripheralUsage,
): { errors: Conflict[]; plan: EncoderPlan | null } {
  if (!usage.enabled || !isTimerEncoder(desc, usage.params)) return { errors: [], plan: null }
  const { id } = desc
  const { remap, pins, params } = usage
  const errors = peripheralParamConflicts(desc, params)
  errors.push(...(usage.remapProblems ?? []))
  const conflict = timerRuntimeConflict(config, data, id)
  if (conflict) errors.push(conflict)

  const ch1 = pins.find(p => p.role === 'ch1')?.pin
  const ch2 = pins.find(p => p.role === 'ch2')?.pin
  if (!ch1 || !ch2) {
    const missing = [!ch1 && 'CH1（A 相）', !ch2 && 'CH2（B 相）'].filter(Boolean)
    errors.push({
      code: 'REMAP_UNDEFINED', level: 'error', peripheral: id,
      message: `${id} 编码器缺少 ${missing.join('、')}，请在同一 remap 档分配双相输入`,
    })
    return { errors, plan: null }
  }
  if (ch1 === ch2 || remap === null) {
    errors.push({
      code: 'REMAP_MISMATCH', level: 'error', peripheral: id,
      message: `${id} 编码器需要同一 remap 档的两个不同引脚`,
    })
    return { errors, plan: null }
  }

  const { encoderPull: pull, encoderFilter: filter } = params
  // 对器件表与驱动能力不匹配的情况也给出诊断，防止丢失生成模块。
  if (errors.length) return { errors, plan: null }
  if (data.chip.remapModel !== 'afio_v1' || (desc.timerBits ?? 16) !== 16 ||
      !Number.isInteger(remap) || remap < 0 || remap > 3 ||
      (pull !== 'None' && pull !== 'Up' && pull !== 'Down') ||
      typeof filter !== 'number' || !Number.isInteger(filter) || filter < 0 || filter > 15) {
    errors.push({
      code: 'PERIPHERAL_DRIVER_UNSUPPORTED', level: 'error', peripheral: id,
      message: `${id} 的编码器配置与 16 位双相输入驱动不匹配`,
    })
    return { errors, plan: null }
  }
  return { errors, plan: { ch1, ch2, remap, pull, filter } }
}

export function encoderReadouts(config: ProjectConfig, data: DeviceData, id: string) {
  const desc = findPeripheralDescriptor(data.peripherals, id)
  const state = config.peripherals?.[id]
  if (!state || !isTimerEncoder(desc, state.params)) return []
  return [
    { label: '计数方式', value: 'A / B 两相正交，四倍频' },
    { label: '计数范围', value: '0 – 65535（16 位循环计数）' },
  ]
}
