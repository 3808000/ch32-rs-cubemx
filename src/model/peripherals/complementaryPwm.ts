// 高级定时器的频率、CKD 和 DTG 在所有输出对之间共享，CCR 各自独立。
import type { Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { derivePeripheralUsage, type PeripheralUsage } from './index'
import { findPeripheralDescriptor, peripheralParamConflicts, type PeripheralDescriptor } from './descriptor'
import { selectedPairs } from './complementaryChannels'
import { pwmDutyCompare, pwmRegisters } from './pwm'
import { fmtFreqHz, isComplementaryPwm, timerClockHz, timerRuntimeConflict } from './timer'

// 对应 ch32-hal a0863eb complementary_pwm::compute_dead_time_value。
// HAL 会向下取整，故先枚举硬件可精确表示的 CK_INT 周期数。等价档优先小 CKD。
function decodeDtg(dtg: number) {
  if (dtg < 0x80) return dtg
  if (dtg < 0xc0) return (64 + (dtg & 63)) * 2
  if (dtg < 0xe0) return (32 + (dtg & 31)) * 8
  return (32 + (dtg & 31)) * 16
}

const deadTimeSteps = [1, 2, 4].flatMap(divider =>
  Array.from({ length: 256 }, (_, dtg) => ({ ticks: divider * decodeDtg(dtg), divider, dtg })),
).sort((a, b) => a.ticks - b.ticks)

/** 输入为死区下限，比较时用整数交叉相乘。超出 4032 个时钟时禁止导出。 */
export function deadTimeSetting(clockHz: number, ns: number) {
  if (!Number.isSafeInteger(clockHz) || clockHz <= 0 || !Number.isSafeInteger(ns) || ns < 0) return null
  const step = deadTimeSteps.find(s => s.ticks * 1e9 >= ns * clockHz)
  return step ? { ...step, actualNs: step.ticks * 1e9 / clockHz } : null
}

interface OutputPair {
  channel: 1 | 2 | 3
  main: string
  complementary: string
  compare: number
}

export function resolveComplementaryPwm(
  config: ProjectConfig, data: DeviceData, desc: PeripheralDescriptor, usage: PeripheralUsage,
) {
  const { params, remap, pins } = usage
  if (!usage.enabled || !isComplementaryPwm(desc, params)) return { errors: [], plan: null }
  const errors = peripheralParamConflicts(desc, params)
  const conflict = timerRuntimeConflict(config, data, desc.id)
  if (conflict) errors.push(conflict)
  errors.push(...(usage.remapProblems ?? []))
  const fail = (code: Conflict['code'], message: string, parameter?: string) => {
    errors.push({ level: 'error', code, peripheral: desc.id, message: `${desc.id} ${message}`, parameter })
  }
  if (errors.length) return { errors, plan: null }

  const { frequencyHz, deadTimeNs } = params
  const clock = timerClockHz(config, data, desc.clockSource)
  const pairs = selectedPairs(params.pairs)
  if (desc.timerBits !== 16 || data.chip.remapModel !== 'afio_v1' || !pairs.length ||
      typeof frequencyHz !== 'number' || typeof deadTimeNs !== 'number') {
    fail('PERIPHERAL_DRIVER_UNSUPPORTED', '当前配置不支持 16 位互补 PWM')
    return { errors, plan: null }
  }
  const period = clock && pwmRegisters(clock, frequencyHz)
  if (!clock || !period) {
    fail('PERIPHERAL_PARAM_INVALID', '当前时钟无法产生所选 PWM 频率', 'frequencyHz')
    return { errors, plan: null }
  }
  const dead = deadTimeSetting(clock, deadTimeNs)
  if (!dead) {
    fail('PERIPHERAL_PARAM_INVALID', `当前时钟下死区上限为 ${Math.floor(4032e9 / clock)} ns`, 'deadTimeNs')
    return { errors, plan: null }
  }
  if (remap === null || !Number.isInteger(remap) || remap < 0 || remap > 255 || !desc.remaps.some(row => row.remap === remap)) {
    fail('REMAP_UNDEFINED', '请选择有效的互补输出映射')
    return { errors, plan: null }
  }
  const channels: OutputPair[] = []
  for (const pair of pairs) {
    const main = pins.find(p => p.role === pair.main)?.pin
    const complementary = pins.find(p => p.role === pair.complementary)?.pin
    if (!main || !complementary || main === complementary) {
      fail('REMAP_UNDEFINED', `${pair.name} 与 ${pair.name}N 需要同档的两个不同引脚`)
      continue
    }
    const duty = params[pair.duty]
    if (typeof duty !== 'number' || !Number.isFinite(duty) || duty < 0 || duty > 100) {
      fail('PERIPHERAL_PARAM_INVALID', `${pair.name} 占空比必须为 0–100%`, pair.duty)
      continue
    }
    const compare = pwmDutyCompare(duty, period.maxDuty)
    // 死区按预分频前的定时器时钟计，CCR 与周期按分频后的计数时钟计。
    const shortTicks = Math.min(compare, period.maxDuty - compare) * (period.prescaler + 1)
    if (duty > 0 && duty < 100 && shortTicks <= dead.ticks) {
      fail('PERIPHERAL_PARAM_INVALID', `${pair.name} 较窄脉冲经量化和死区后消失，请调整占空比、频率或死区`, pair.duty)
    }
    channels.push({ channel: pair.channel, main, complementary, compare })
  }
  if (errors.length) return { errors, plan: null }
  return { errors, plan: {
    remap, frequencyHz, channels, clock, period, deadTimeTicks: dead.ticks,
    actualDeadTimeNs: dead.actualNs, divider: dead.divider, dtg: dead.dtg,
  } }
}

export function complementaryPwmReadouts(config: ProjectConfig, data: DeviceData, id: string) {
  const desc = findPeripheralDescriptor(data.peripherals, id)
  if (!desc || !isComplementaryPwm(desc, config.peripherals?.[id]?.params ?? {})) return []
  const usage = derivePeripheralUsage(config, data).find(u => u.id === id)
  if (!usage) return []
  const { plan } = resolveComplementaryPwm(config, data, desc, usage)
  if (!plan) return []
  const { clock, period, channels, divider, dtg, actualDeadTimeNs, deadTimeTicks } = plan
  return [
    { label: '定时器时钟', value: fmtFreqHz(clock) },
    { label: '实际频率', value: fmtFreqHz(period.actualHz) },
    { label: 'PSC/ARR', value: `${period.prescaler} / ${period.reload}` },
    { label: '实际死区', value: `${Number(actualDeadTimeNs.toFixed(3))} ns（${deadTimeTicks} 个时钟）` },
    { label: 'CKD / DTG', value: `÷${divider} / 0x${dtg.toString(16).padStart(2, '0').toUpperCase()}` },
    ...channels.map(c => ({
      label: `CH${c.channel} / CH${c.channel}N`,
      value: `${c.main} / ${c.complementary}（CCR${c.channel} = ${c.compare}）`,
    })),
  ]
}
