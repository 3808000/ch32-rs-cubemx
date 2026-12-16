// PWM 领域模型（M21）：SimplePwm 打点公式、参数/引脚/运行时诊断与只读读数。
// UI（checkConflicts 统一注册 / 卡片读数）与生成（codegen/pwm.ts）同源消费本模块。
//
// HAL 真值（ch32-hal a0863eb，docs/HAL_API_NOTES.md §23）：
// - timer/low_level.rs `period_registers`（边沿对齐 PWM）：
//   ticks = floor(timer_hz / requested_hz)；max_ticks = 2^bits - 1；
//   PSC = floor((ticks - 1) / max_ticks)（u16）；ARR = floor(ticks / (PSC + 1)) - 1；
//   输出频率 = timer_hz / ((PSC + 1) * (ARR + 1))；get_max_duty() = ARR + 1。
// - V203 TIM2 是 GPTM（ch32-data FV2x_V3x_GP16_TIM234.yaml）→ 16-bit；
//   计数时钟为 APB1 定时器域（PCLK1_TIM：APB1 预分频=1 时等于 PCLK1，否则 ×2，
//   rcc/shared.rs apb_timer_clk），与时钟模型 computeClock().pclk1TimMhz 同源。
// - ch32-hal embassy 时基固定 time-driver-tim2（codegen/cargo.ts feats；
//   HAL embassy/time_driver_tim.rs），TIM2 被占用时配置期拒绝 PWM。
import type { ClockFrequencies, Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { computeClock, mergeClockConfig } from '@/model/clock'
import { CH32_EMBASSY_TIME_DRIVER, resolveHalBackend } from '@/model/halBackend'
import { derivePeripheralUsage } from './index'
import { findPeripheralDescriptor, listPeripheralDescriptors, onChipParamConflicts } from './descriptor'
import type { PeripheralDescriptor } from './descriptor'

/** PWM 驱动标识（peripherals.json onChip.driver）。 */
export const PWM_DRIVER = 'pwm'

/** 派生定时器域引用 → 时钟模型频率字段（数据驱动，无芯片名分支）。 */
const TIMER_DOMAIN_MHZ: Record<string, (f: ClockFrequencies) => number> = {
  APB1_TIMER: (f) => f.pclk1TimMhz,
  APB2_TIMER: (f) => f.pclk2TimMhz,
}

/** SimplePwm 打点结果（边沿对齐向上计数，PwmMode1）。 */
export interface PwmRegisters {
  /** 预分频寄存器值（HAL 写入 PSC，实际分频 = prescaler + 1）。 */
  prescaler: number
  /** 自动重载寄存器值（HAL 写入 ATRLR，实际周期 = reload + 1 个计数）。 */
  reload: number
  /** get_max_duty() = ARR + 1（100% 占空比比较值）。 */
  maxDuty: number
  /** 实际输出频率 timer_hz / ((PSC + 1) * (ARR + 1))，Hz（精确有理值）。 */
  actualHz: number
}

/**
 * 逐字镜像 HAL period_registers 的 floor 公式（pwm=true、center_aligned=false）。
 * 不可表示（HAL 会 assert/unwrap panic）时返回 null：频率非正整数、ticks<1、PSC 超 u16。
 * bits 缺省 16（V203 TIM2=GPTM）；32-bit 打点按 GPTM32 同公式（max_ticks=2^32-1）。
 */
export function pwmRegisters(clockHz: number, frequencyHz: number, bits: 16 | 32 = 16): PwmRegisters | null {
  if (!Number.isFinite(clockHz) || clockHz <= 0) return null
  if (!Number.isInteger(frequencyHz) || frequencyHz <= 0) return null
  const ticks = Math.floor(clockHz / frequencyHz)
  if (ticks < 1) return null
  const maxTicks = 2 ** bits - 1
  const prescaler = Math.floor((ticks - 1) / maxTicks)
  if (prescaler > 0xffff) return null
  const period = Math.floor(ticks / (prescaler + 1))
  const reload = period - 1
  if (reload < 0 || reload > 0xffffffff) return null
  return { prescaler, reload, maxDuty: reload + 1, actualHz: clockHz / ((prescaler + 1) * (reload + 1)) }
}

/** 占空比比较值：floor(dutyPercent × maxDuty / 100)，0% → 0、100% → maxDuty（HAL set_duty 上界）。 */
export function pwmDutyCompare(dutyPercent: number, maxDuty: number): number {
  return Math.floor((dutyPercent * maxDuty) / 100)
}

/**
 * PWM 计数时钟（Hz）：按实例 clockSource 引用的定时器域取时钟模型频率。
 * 域未知 / 时钟无效（SYSCLK=0 等，由时钟规则报错）返回 null。
 */
export function pwmTimerClockHz(config: ProjectConfig, data: DeviceData, clockSource?: string): number | null {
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

function isPwmDescriptor(desc: PeripheralDescriptor | null): desc is PeripheralDescriptor {
  return desc?.kind === 'onChip' && desc.driver === PWM_DRIVER
}

/** 参数语义兜底（数据 ParamSpec 之外 PWM 自身的合法域）；已被规格报过的键不重复报。 */
function pwmSemanticParamIssues(desc: PeripheralDescriptor, params: Record<string, string | number | boolean>, flagged: Set<string | undefined>): Conflict[] {
  const out: Conflict[] = []
  const label = (key: string) => desc.params[key]?.label ?? key
  const freq = params.frequencyHz
  if (!flagged.has('frequencyHz') && (typeof freq !== 'number' || !Number.isInteger(freq) || freq < 1)) {
    out.push({ code: 'PERIPHERAL_PARAM_INVALID', level: 'error', message: `${desc.id} 参数「${label('frequencyHz')}」必须为正整数`, peripheral: desc.id, parameter: 'frequencyHz' })
  }
  const duty = params.dutyPercent
  if (!flagged.has('dutyPercent') && (typeof duty !== 'number' || !Number.isFinite(duty) || duty < 0 || duty > 100)) {
    out.push({ code: 'PERIPHERAL_PARAM_INVALID', level: 'error', message: `${desc.id} 参数「${label('dutyPercent')}」必须在 0–100 之间`, peripheral: desc.id, parameter: 'dutyPercent' })
  }
  return out
}

/**
 * PWM 配置期诊断（UI 与生成同源；由统一 conflict 注册接入 checkConflicts）。
 * 覆盖：ParamSpec 参数校验 + PWM 语义兜底 / 核心引脚缺失与 remap 表一致性 /
 * embassy time-driver-tim2 占用 / 频率按 floor 公式可表示性。
 * 已分配 AF 引脚对 remap.json 的真值校验由通用 pinRules 完成，此处不重复。
 */
export function pwmIssues(config: ProjectConfig, data: DeviceData): Conflict[] {
  const out: Conflict[] = []
  const usages = derivePeripheralUsage(config, data)
  const embassy = config.features?.embassy ?? false
  const ch32Backend = resolveHalBackend(config, data) === 'ch32-hal'

  for (const desc of listPeripheralDescriptors(data.peripherals)) {
    if (!isPwmDescriptor(desc)) continue
    const usage = usages.find((u) => u.id === desc.id)
    if (!usage?.enabled) continue

    // 1. 参数合法性（ParamSpec 同源 + PWM 语义兜底）
    const paramIssues = onChipParamConflicts(desc, usage.params)
    out.push(...paramIssues)
    const flagged = new Set(paramIssues.map((c) => c.parameter))
    const semanticIssues = pwmSemanticParamIssues(desc, usage.params, flagged)
    out.push(...semanticIssues)
    const paramsValid = semanticIssues.length === 0
      && !paramIssues.some((c) => c.parameter === 'frequencyHz' || c.parameter === 'dutyPercent')

    // 2. 核心引脚真值：缺失 → 无法生成；remap 档必须给出该角色 → 引脚组合
    for (const role of desc.coreRoles) {
      const signal = `${desc.id}_${role.toUpperCase()}`
      const pinUse = usage.pins.find((p) => p.role === role)
      if (!pinUse) {
        out.push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${desc.id} 已启用但缺 ${role.toUpperCase()} 引脚，无法生成初始化代码`, peripheral: desc.id })
        continue
      }
      const row = desc.remaps.find((r) => r.remap === usage.remap)
      if (!row || row.roles[role] !== pinUse.pin) {
        out.push({ code: 'REMAP_MISMATCH', level: 'error', message: `${desc.id} remap=${usage.remap} 无 ${signal}@${pinUse.pin} 组合（外设 remap 表）`, pins: [pinUse.pin], peripheral: desc.id })
      }
    }

    // 3. 运行时占用：ch32-hal embassy 时基固定 TIM2（time-driver-tim2）
    if (embassy && ch32Backend && desc.id === CH32_EMBASSY_TIME_DRIVER) {
      out.push({
        code: 'TIMER_RUNTIME_CONFLICT',
        level: 'error',
        message: `${desc.id} 已被 embassy 时基占用（ch32-hal time-driver-tim2），无法同时输出 PWM；请关闭 embassy 或改用其它定时器`,
        peripheral: desc.id,
      })
    }

    // 4. 频率可表示性（参数合法且计数时钟有效时按 HAL floor 公式判定）
    if (paramsValid) {
      const clockHz = pwmTimerClockHz(config, data, desc.clockSource)
      const freq = usage.params.frequencyHz as number
      if (clockHz !== null && pwmRegisters(clockHz, freq, desc.timerBits ?? 16) === null) {
        out.push({
          code: 'PERIPHERAL_PARAM_INVALID',
          level: 'error',
          message: `${desc.id} 参数「${desc.params.frequencyHz?.label ?? 'frequencyHz'}」${freq} Hz 无法由定时器时钟 ${fmtFreqHz(clockHz)} 分频得到（${desc.timerBits ?? 16} 位计数，PSC ≤ 65535）`,
          peripheral: desc.id,
          parameter: 'frequencyHz',
        })
      }
    }
  }
  return out
}

/**
 * PWM 只读运行读数（卡片 ReadoutList 消费；签名与 peripheralReadouts 行形状一致）。
 * 非 PWM 实例返回 []；参数非法/时钟无效时只给出可确定的时钟行，不编造频率。
 */
export function pwmReadouts(config: ProjectConfig, data: DeviceData, id: string): { label: string; value: string }[] {
  const desc = findPeripheralDescriptor(data.peripherals, id)
  if (!isPwmDescriptor(desc) || !desc.clockSource) return []
  const usage = derivePeripheralUsage(config, data).find((u) => u.id === id)
  if (!usage) return []
  const rows: { label: string; value: string }[] = [{ label: '时钟域', value: desc.clockSource }]

  const clockHz = pwmTimerClockHz(config, data, desc.clockSource)
  if (clockHz === null) return rows
  rows.push({ label: '计数时钟', value: fmtFreqHz(clockHz) })

  const { frequencyHz: freq, dutyPercent } = usage.params
  if (typeof freq !== 'number' || typeof dutyPercent !== 'number') return rows
  const regs = pwmRegisters(clockHz, freq, desc.timerBits ?? 16)
  if (regs === null || !Number.isFinite(dutyPercent) || dutyPercent < 0 || dutyPercent > 100) return rows

  const duty = pwmDutyCompare(dutyPercent, regs.maxDuty)
  const actualDuty = Number(((100 * duty) / regs.maxDuty).toFixed(4))
  rows.push(
    { label: '实际频率', value: fmtFreqHz(regs.actualHz) },
    { label: '占空比', value: `${actualDuty} %（${duty}/${regs.maxDuty}）` },
    { label: 'PSC/ARR', value: `${regs.prescaler} / ${regs.reload}` },
  )
  return rows
}
