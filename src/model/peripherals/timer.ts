// 计数时基和实例占用由各定时器模式共用。工作模式只决定输出通道及更新事件的用途。
import type { ClockFrequencies, Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { computeClock, mergeClockConfig } from '@/model/clock'
import { CH32_EMBASSY_TIME_DRIVER, resolveHalBackend } from '@/model/halBackend'
import type { PeripheralDescriptor } from './descriptor'
import type { PeripheralUsage } from './index'

/** 旧工程没有 opMode 时才回退 PWM，新增模式必须显式匹配自己的驱动。 */
export function isTimerPwm(desc: PeripheralDescriptor | null, params: PeripheralUsage['params']): boolean {
  return desc?.driver === 'timer' && (params.opMode === undefined || params.opMode === 'pwm')
}

export function isComplementaryPwm(desc: PeripheralDescriptor | null, params: PeripheralUsage['params']): boolean {
  return desc?.driver === 'timer' && params.opMode === 'complementary'
}

export function isTimerEncoder(desc: PeripheralDescriptor | null, params: PeripheralUsage['params']): boolean {
  return desc?.driver === 'timer' && params.opMode === 'encoder'
}

export function isTimerUpdate(desc: PeripheralDescriptor | null, params: PeripheralUsage['params']): boolean {
  return desc?.driver === 'timer' && params.opMode === 'update'
}

export function timerRuntimeConflict(config: ProjectConfig, data: DeviceData, id: string): Conflict | null {
  if (resolveHalBackend(config, data) !== 'ch32-hal') {
    return {
      code: 'PERIPHERAL_DRIVER_UNSUPPORTED', level: 'error', peripheral: id,
      message: `${id} 的定时器驱动需要 ch32-hal 后端`,
    }
  }
  if (!config.features?.embassy || id !== CH32_EMBASSY_TIME_DRIVER) return null
  return {
    code: 'TIMER_RUNTIME_CONFLICT', level: 'error', peripheral: id,
    message: `${id} 已被 Embassy 时基占用（ch32-hal time-driver-tim2），请关闭 Embassy 或改用其它定时器`,
  }
}

/** 派生定时器域引用 → 时钟模型频率字段（数据驱动，无芯片名分支）。 */
const TIMER_DOMAIN_MHZ: Record<string, (f: ClockFrequencies) => number> = {
  APB1_TIMER: (f) => f.pclk1TimMhz,
  APB2_TIMER: (f) => f.pclk2TimMhz,
}

/**
 * 定时器计数时钟（Hz）：按实例 clockSource 引用的定时器域取时钟模型频率。
 * 域未知 / 时钟无效（SYSCLK=0 等，由时钟规则报错）返回 null。
 */
export function timerClockHz(config: ProjectConfig, data: DeviceData, clockSource?: string): number | null {
  const pick = clockSource ? TIMER_DOMAIN_MHZ[clockSource] : undefined
  if (!pick) return null
  const freqs = computeClock(data.clock, mergeClockConfig(data.clock, config.clock))
  const mhz = pick(freqs)
  if (!Number.isFinite(mhz) || mhz <= 0) return null
  return Math.round(mhz * 1e6)
}

/** Hz → 人读频率（读数/诊断共用；确定性格式化，不含随机/时间戳）。 */
export function fmtFreqHz(hz: number): string {
  if (!Number.isFinite(hz)) return '—'
  if (hz >= 1e6) return `${parseFloat((hz / 1e6).toFixed(3))} MHz`
  if (hz >= 1e3) return `${parseFloat((hz / 1e3).toFixed(3))} kHz`
  return `${parseFloat(hz.toFixed(2))} Hz`
}

/**
 * 锁定 HAL 的 period_registers，边沿对齐、向上计数。
 * 更新中断可用完整的 2^bits 个计数，PWM 需为 100% 占空比的 CCR 留出一格。
 */
export function timerPeriod(clockHz: number, frequencyHz: number, bits: 16 | 32, mode: 'pwm' | 'update') {
  if (!Number.isSafeInteger(clockHz) || clockHz <= 0 || !Number.isSafeInteger(frequencyHz) || frequencyHz <= 0) return null
  const ticks = Math.floor(clockHz / frequencyHz)
  if (ticks < 1) return null
  const maxTicks = 2 ** bits - (mode === 'pwm' ? 1 : 0)
  const prescaler = Math.floor((ticks - 1) / maxTicks)
  if (prescaler > 0xffff) return null
  const period = Math.floor(ticks / (prescaler + 1))
  return { prescaler, reload: period - 1, actualHz: clockHz / ((prescaler + 1) * period) }
}
