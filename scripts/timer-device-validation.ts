// M21.3：driver=timer 片内定时器实例的器件数据校验（独立于 validate-device-data.mjs，便于单测）。
// 校验契约字段：updateIrq / modes（pwm 默认保留 ch1，update 不占引脚，encoder 双相输入）/ params.frequencyHz /
// timerBits / 时钟域（APB1_TIMER 或 APB2_TIMER）。只做纯数据检查，不依赖器件名分支。

import { complementaryChannels } from '../src/model/peripherals/complementaryChannels'
import { irqKey } from '../src/model/irq'

const TIMER_CLOCK_DOMAINS = new Set(['APB1_TIMER', 'APB2_TIMER'])
const TIMER_MODE_IDS = new Set(['pwm', 'update', 'encoder', 'complementary'])
const ENCODER_PULL_OPTIONS = ['None', 'Up', 'Down']
const COMPLEMENTARY_ROLES = complementaryChannels.flatMap(c => [c.main, c.complementary])
const COMPLEMENTARY_PAIRS = ['CH1', 'CH2', 'CH3', 'CH1+CH2', 'CH1+CH3', 'CH2+CH3', 'CH1+CH2+CH3']
const COMPLEMENTARY_PARAMS = ['frequencyHz', 'pairs', 'deadTimeNs', 'dutyPercent', 'duty2Percent', 'duty3Percent']

interface InterruptTable {
  irqs?: { name?: unknown }[]
}

export interface TimerValidationContext {
  interrupts?: InterruptTable
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function nonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim() !== ''
}

function validateFrequencyParam(params: Record<string, unknown>, out: string[]): void {
  const spec = params.frequencyHz
  if (!isRecord(spec)) {
    out.push('params.frequencyHz 缺失或不是参数描述')
    return
  }
  if (spec.kind !== 'number') {
    out.push('params.frequencyHz 必须是 number 参数')
    return
  }
  const def = spec.default
  if (typeof def !== 'number' || !Number.isFinite(def) || !Number.isInteger(def) || def <= 0) {
    out.push('params.frequencyHz.default 必须为正整数频率（Hz）')
  }
  if (spec.min !== undefined && (typeof spec.min !== 'number' || !Number.isFinite(spec.min) || spec.min < 1)) {
    out.push('params.frequencyHz.min 必须 ≥ 1')
  }
  if (spec.integer !== undefined && spec.integer !== true) {
    out.push('params.frequencyHz.integer 必须为 true')
  }
}

function validatePercentParam(params: Record<string, unknown>, key: string, out: string[]): void {
  const spec = params[key]
  if (!isRecord(spec)) {
    out.push(`params.${key} 缺失或不是参数描述`)
    return
  }
  if (spec.kind !== 'number') {
    out.push(`params.${key} 必须是 number 参数`)
    return
  }
  const def = spec.default
  if (typeof def !== 'number' || !Number.isFinite(def) || def < 0 || def > 100) {
    out.push(`params.${key}.default 必须在 0–100 之间`)
  }
  if (spec.min !== undefined && (typeof spec.min !== 'number' || spec.min < 0)) {
    out.push(`params.${key}.min 不得小于 0`)
  }
  if (spec.max !== undefined && (typeof spec.max !== 'number' || spec.max > 100)) {
    out.push(`params.${key}.max 不得超过 100`)
  }
}

function validateEncoderParams(params: Record<string, unknown>, out: string[]): void {
  const pull = params.encoderPull
  if (!isRecord(pull)) {
    out.push('params.encoderPull 缺失或不是参数描述')
  } else if (pull.kind !== 'select') {
    out.push('params.encoderPull 必须是 select 参数')
  } else {
    const options = Array.isArray(pull.options) ? pull.options : []
    if (options.length !== ENCODER_PULL_OPTIONS.length || !ENCODER_PULL_OPTIONS.every((o) => options.includes(o))) {
      out.push("params.encoderPull.options 必须为 'None' / 'Up' / 'Down'")
    }
    if (pull.default !== 'None') out.push("params.encoderPull.default 必须为 'None'")
  }

  const filter = params.encoderFilter
  if (!isRecord(filter)) {
    out.push('params.encoderFilter 缺失或不是参数描述')
  } else if (filter.kind !== 'number') {
    out.push('params.encoderFilter 必须是 number 参数')
  } else {
    if (filter.integer !== true) out.push('params.encoderFilter 必须是整数参数（integer: true）')
    if (filter.default !== 0) out.push('params.encoderFilter.default 必须为 0')
    if (filter.min !== 0 || filter.max !== 15) out.push('params.encoderFilter 范围必须为 0..15')
  }
}

/** 可选 encoder 模式：正交双相 ch1+ch2 同一 remap 行不同引脚、16 位、独立参数契约。 */
function validateEncoderMode(
  oc: Record<string, unknown>,
  modes: Record<string, unknown>[],
  params: Record<string, unknown>,
  out: string[],
): void {
  const encoder = modes.find((m) => m.id === 'encoder')
  if (!encoder) return
  const pins = Array.isArray(encoder.pins) ? encoder.pins : null
  if (pins && !(pins.length === 2 && pins.includes('ch1') && pins.includes('ch2'))) {
    out.push('encoder 模式 pins 必须为 [ch1, ch2]（正交双相两路）')
  }
  if (Array.isArray(encoder.params)) {
    const exact = encoder.params.length === 2 && encoder.params[0] === 'encoderPull' && encoder.params[1] === 'encoderFilter'
    if (!exact) out.push('encoder 模式 params 必须按顺序为 [encoderPull, encoderFilter]（不使用 frequencyHz/dutyPercent）')
  }
  const remaps = Array.isArray(oc.remaps) ? oc.remaps : []
  const complete = remaps.every(row => {
    if (!isRecord(row) || !isRecord(row.roles)) return false
    const { ch1, ch2 } = row.roles
    return nonEmptyString(ch1) && nonEmptyString(ch2) && ch1 !== ch2
  })
  if (!remaps.length || !complete) out.push('encoder 模式每个 remap 档都须在同一行声明 ch1/ch2 且引脚不同')
  if ((oc.timerBits ?? 16) !== 16) out.push('encoder 模式要求 timerBits=16（16 位满量程）')
  validateEncoderParams(params, out)
}

function validateComplementaryParams(params: Record<string, unknown>, out: string[]): void {
  const pairs = params.pairs
  if (!isRecord(pairs)) {
    out.push('params.pairs 缺失或不是参数描述')
  } else if (pairs.kind !== 'select') {
    out.push('params.pairs 必须是 select 参数')
  } else {
    const options = Array.isArray(pairs.options) ? pairs.options : []
    if (options.length !== COMPLEMENTARY_PAIRS.length || !COMPLEMENTARY_PAIRS.every((o) => options.includes(o))) {
      out.push('params.pairs.options 必须涵盖 CH1 / CH2 / CH3 的七种单对与组合')
    }
    if (pairs.default !== 'CH1') out.push("params.pairs.default 必须为 'CH1'")
  }

  const dead = params.deadTimeNs
  if (!isRecord(dead)) {
    out.push('params.deadTimeNs 缺失或不是参数描述')
  } else if (dead.kind !== 'number') {
    out.push('params.deadTimeNs 必须是 number 参数')
  } else {
    if (dead.integer !== true) out.push('params.deadTimeNs 必须是整数参数（integer: true）')
    const def = dead.default
    if (typeof def !== 'number' || !Number.isFinite(def) || !Number.isInteger(def) || def < 0) {
      out.push('params.deadTimeNs.default 必须为非负整数（ns）')
    }
    if (dead.min !== undefined && (typeof dead.min !== 'number' || !Number.isFinite(dead.min) || dead.min < 0)) {
      out.push('params.deadTimeNs.min 不得小于 0')
    }
  }
  validatePercentParam(params, 'duty2Percent', out)
  validatePercentParam(params, 'duty3Percent', out)
}

/** 可选 complementary 模式：六路全集、每个 remap 档成对完整且引脚不同、参数契约。 */
function validateComplementaryMode(
  oc: Record<string, unknown>,
  modes: Record<string, unknown>[],
  params: Record<string, unknown>,
  out: string[],
): void {
  const complementary = modes.find((m) => m.id === 'complementary')
  if (!complementary) return
  if (oc.timerBits !== 16) out.push('complementary 模式要求 timerBits=16')
  if (Array.isArray(complementary.pins)) {
    const pins = complementary.pins
    if (!(pins.length === COMPLEMENTARY_ROLES.length && COMPLEMENTARY_ROLES.every((r) => pins.includes(r)))) {
      out.push('complementary 模式 pins 必须包含完整六路 [ch1, ch1n, ch2, ch2n, ch3, ch3n]')
    }
  }
  if (Array.isArray(complementary.params)) {
    const exact =
      complementary.params.length === COMPLEMENTARY_PARAMS.length &&
      complementary.params.every((key, index) => key === COMPLEMENTARY_PARAMS[index])
    if (!exact) out.push('complementary 模式 params 必须按顺序为 [frequencyHz, pairs, deadTimeNs, dutyPercent, duty2Percent, duty3Percent]')
  }
  const remaps = Array.isArray(oc.remaps) ? oc.remaps : []
  const complete = remaps.length > 0 && remaps.every((row) => {
    const roles = isRecord(row) && isRecord(row.roles) ? row.roles : null
    if (!roles) return false
    const pins = COMPLEMENTARY_ROLES.map((role) => roles[role])
    return pins.every(nonEmptyString) && new Set(pins).size === pins.length
  })
  if (!complete) out.push('complementary 模式每个 remap 档必须成对声明 ch1/ch1n、ch2/ch2n、ch3/ch3n 且引脚互不相同')
  validateComplementaryParams(params, out)
}

/**
 * 校验单个 driver=timer 的 peripherals.json onChip 条目。
 * 返回中文错误消息列表（空数组 = 通过）；由 validate-device-data.mjs 统一带上 onChip.<id> 前缀。
 */
export function validateTimerOnChip(oc: unknown, ctx: TimerValidationContext = {}): string[] {
  if (!isRecord(oc) || oc.driver !== 'timer') return []
  const out: string[] = []

  // 参数与计数位宽 / 时钟域
  if (oc.timerBits !== undefined && oc.timerBits !== 16 && oc.timerBits !== 32) {
    out.push(`timerBits 只能是 16 或 32（当前 ${String(oc.timerBits)}）`)
  }
  if (!nonEmptyString(oc.clockSource)) {
    out.push('driver=timer 必须声明 clockSource（APB1_TIMER 或 APB2_TIMER）')
  } else if (!TIMER_CLOCK_DOMAINS.has(oc.clockSource)) {
    out.push(`clockSource「${oc.clockSource}」必须是 APB1_TIMER 或 APB2_TIMER（定时器时钟域）`)
  }
  const params = isRecord(oc.params) ? oc.params : {}
  validateFrequencyParam(params, out)
  validatePercentParam(params, 'dutyPercent', out)

  // remaps 角色表：模式 pins 只能引用其中已声明的角色
  const roleUnion = new Set<string>()
  if (Array.isArray(oc.remaps)) {
    for (const row of oc.remaps) {
      if (!isRecord(row) || !isRecord(row.roles)) continue
      for (const role of Object.keys(row.roles)) roleUnion.add(role)
    }
  }
  const coreRoles = Array.isArray(oc.coreRoles)
    ? oc.coreRoles.filter((r): r is string => typeof r === 'string')
    : []
  if (!coreRoles.includes('ch1')) out.push('coreRoles 必须包含 pwm 核心角色 ch1')

  // modes：必须含 pwm（默认首模式且保留 ch1）与 update（不占引脚）
  const modes: Record<string, unknown>[] = []
  const modeIds = new Set<string>()
  if (!Array.isArray(oc.modes) || oc.modes.length === 0) {
    out.push('driver=timer 的 modes 必须是非空数组（至少含 pwm 与 update）')
  } else {
    oc.modes.forEach((raw, index) => {
      if (!isRecord(raw)) {
        out.push(`modes[${index}] 必须是对象`)
        return
      }
      const id = nonEmptyString(raw.id) ? raw.id.trim() : ''
      if (!id) out.push(`modes[${index}].id 必须是非空字符串`)
      else if (modeIds.has(id)) out.push(`modes.id 重复：${id}`)
      else {
        modeIds.add(id)
        if (!TIMER_MODE_IDS.has(id)) out.push(`不支持的 timer 模式「${id}」（仅支持 pwm / update / encoder / complementary）`)
      }
      const mctx = id ? `modes.${id}` : `modes[${index}]`
      if (!nonEmptyString(raw.label)) out.push(`${mctx}.label 必须是非空字符串`)

      if (!Array.isArray(raw.pins) || !raw.pins.every((p) => typeof p === 'string')) {
        out.push(`${mctx}.pins 必须是字符串数组`)
      } else {
        if (id === 'update' && raw.pins.length > 0) {
          out.push('update 模式必须 pins: []（定时更新中断不占用引脚）')
        }
        for (const role of raw.pins) {
          if (!roleUnion.has(role)) out.push(`${mctx}.pins 角色 ${role} 未在 remaps 角色表中声明`)
        }
      }

      if (!Array.isArray(raw.params) || !raw.params.every((p) => typeof p === 'string')) {
        out.push(`${mctx}.params 必须是字符串数组`)
      } else {
        for (const key of raw.params) {
          if (!Object.hasOwn(params, key)) out.push(`${mctx}.params 引用未知参数 ${key}`)
        }
        if (id === 'update' && !raw.params.includes('frequencyHz')) {
          out.push('update 模式 params 必须包含 frequencyHz')
        }
        if (id === 'pwm') {
          if (!raw.params.includes('frequencyHz')) out.push('pwm 模式 params 必须包含 frequencyHz')
          if (!raw.params.includes('dutyPercent')) out.push('pwm 模式 params 必须包含 dutyPercent')
        }
      }
      modes.push(raw)
    })
    const pwm = modes.find((m) => m.id === 'pwm')
    const update = modes.find((m) => m.id === 'update')
    if (!pwm) out.push('driver=timer 必须声明 pwm 模式')
    else {
      if (modes[0]?.id !== 'pwm') out.push('modes[0] 必须是 pwm（缺省模式保持 PWM）')
      if (Array.isArray(pwm.pins) && !pwm.pins.includes('ch1')) out.push('pwm 模式必须保留核心角色 ch1')
    }
    if (!update) out.push('driver=timer 必须声明 update 模式（定时更新中断）')
    validateEncoderMode(oc, modes, params, out)
    validateComplementaryMode(oc, modes, params, out)
  }

  // updateIrq：update 模式必填，且按规范键命中 interrupts.irqs
  if (!nonEmptyString(oc.updateIrq)) {
    out.push('update 模式必须声明 updateIrq（中断名）')
  } else {
    const key = irqKey(oc.updateIrq)
    const irqs = Array.isArray(ctx.interrupts?.irqs) ? ctx.interrupts.irqs : []
    if (!irqs.some(entry => nonEmptyString(entry?.name) && irqKey(entry.name) === key)) {
      out.push(`updateIrq「${oc.updateIrq}」不在 interrupts.irqs 中断表中（规范键 ${key}）`)
    }
  }
  return out
}
