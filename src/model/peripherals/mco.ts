// M21：RCC MCO（微控制器时钟输出）模型——可选源、实际输出频率、名义上限与卡片读数。
//
// 数据契约（M21）：peripherals.json 的 onChip 条目以 driver='mco' 声明 MCO 实例，
//   - coreRoles: ['mco']：引脚角色名（信号 <id>_MCO，如 RCC_MCO）；
//   - remaps: [{ remap, roles: { mco: 'PA8' } }]（存在即 pinModel='af'）；
//   - params.source: select，options 为 HAL McoSource 变体名（HSI/SYSCLK/HSE/PLL_DIV2…）。
// 引脚/启用/参数与 USART/SPI/I2C 走同一套统一描述 + derivePeripheralUsage 推导（M20.1），
// 因此「显式启用」和「AF 赋值」都是启用；本模块只补 MCO 自身的时钟语义。
//
// HAL 依据（reference/ch32-hal @ a0863eb）：
//   - src/rcc/mco.rs:92-113：Mco::new(pin, source) 写 RCC_CFGR0.MCO，再把引脚配成
//     AF 推挽 Speed::High；不改变时钟树，故必须在 rcc::init 之后调用。
//   - src/rcc/v3.rs:82-83（"won't close hsi"）、:216-218（init 只等 HSIRDY）：
//     HAL 没有关闭 HSI 的开关 → HSI 在 init 之后始终可用，是恒可用的 MCO 源。
//   - src/rcc/v3.rs:221-236：只在 cfg.hse=Some 时打开 HSE；:240-262/365-373：
//     只在 cfg.pll=Some 时打开 PLL。codegen/clock.ts 的 usesHse 决定 cfg.hse，
//     cfg.pll 只在配置 source='PLL' 时写出 → HSE/PLL 源的可用性按当前时钟配置判定。
//   - src/gpio.rs:25-45：Speed::High = OUTPUT_50MHZ（GPIO 最高档），因此 MCO 名义上限取
//     50MHz。WCH 数据手册未单列 fMCO，本模块不臆造更低/更高上限，超限即报错。
//   - MCO[3:0] 枚举逐字由 metapac rcc_v3（c4dc526）给出：NO_CLK/SYSCLK/HSI/HSE/PLL_DIV2；
//     PLL2/PLL3*/XT1 属 d8c 等其它封装，M21 不建模（数据声明后按「未建模」诚实报错）。
import type { ClockConfig, Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { computeClock, mergeClockConfig, sourceFreqMhz } from '@/model/clock'
import { derivePeripheralUsage } from './index'
import { findPeripheralDescriptor, onChipParamConflicts } from './descriptor'
import type { PeripheralDescriptor } from './descriptor'

/** MCO 名义上限（MHz）：HAL 把输出引脚配成 GPIO 50MHz 档（见文件头 gpio.rs 依据）。 */
export const MCO_NOMINAL_MAX_MHZ = 50

/** 本模块建模的 McoSource 变体（其余变体由数据声明后按「未建模」诚实报错）。 */
export const MCO_SOURCE_KINDS = ['NO_CLK', 'SYSCLK', 'HSI', 'HSE', 'PLL_DIV2'] as const
export type McoSourceKind = (typeof MCO_SOURCE_KINDS)[number]

/** onChip 条目的驱动标识（数据层 driver 字段）。 */
export const MCO_DRIVER = 'mco'
function isMcoDescriptor(desc: PeripheralDescriptor | null): desc is PeripheralDescriptor {
  return desc?.kind === 'onChip' && desc.driver === MCO_DRIVER
}

/** MHz → 读数文本（整数直出，小数保留两位）。 */
export function formatMcoMhz(mhz: number): string {
  if (!Number.isFinite(mhz)) return '—'
  return Number.isInteger(mhz) ? `${mhz}MHz` : `${parseFloat(mhz.toFixed(2))}MHz`
}

/** 时钟配置是否让 HAL 打开 HSE（与 codegen/clock.ts 的 usesHse 同义）。 */
function configUsesHse(cfg: ClockConfig): boolean {
  return cfg.source === 'HSE' || (cfg.source === 'PLL' && cfg.pllSource === 'HSE')
}

interface SourceClock {
  /** 源标识是否被本模块建模 */
  modeled: boolean
  /** 实际输出 MHz；null = 当前配置下不可用或无法计算 */
  mhz: number | null
  /** mhz=null 的原因（modeled=false 时为空） */
  reason?: string
}

/** 某个 MCO 源在当前时钟配置下的实际输出。 */
function sourceClock(config: ProjectConfig, data: DeviceData, source: string): SourceClock {
  const spec = data.clock
  const cfg = mergeClockConfig(spec, config.clock)

  if (source === 'NO_CLK') return { modeled: true, mhz: null }

  if (source === 'HSI') {
    // HAL 无关闭 HSI 的开关（Config 的 hsi 字段已删除，注释「won't close hsi」）→ 恒可用。
    const mhz = sourceFreqMhz(spec, 'HSI', cfg)
    return mhz === null
      ? { modeled: true, mhz: null, reason: '时钟数据缺少 HSI 频率' }
      : { modeled: true, mhz }
  }

  if (source === 'SYSCLK') {
    const mhz = computeClock(spec, cfg).sysclkMhz
    return mhz > 0
      ? { modeled: true, mhz }
      : { modeled: true, mhz: null, reason: '当前时钟配置的 SYSCLK 为 0（配置非法），没有可输出时钟' }
  }

  if (source === 'HSE') {
    if (!configUsesHse(cfg)) {
      return {
        modeled: true,
        mhz: null,
        reason: '当前时钟配置既不走 HSE 也不用 HSE 作 PLL 源，HAL rcc::init 不会打开 HSE',
      }
    }
    const mhz = cfg.hxtalMhz ?? sourceFreqMhz(spec, 'HSE', cfg)
    return typeof mhz === 'number' && mhz > 0
      ? { modeled: true, mhz }
      : { modeled: true, mhz: null, reason: '时钟数据缺少 HSE 频率' }
  }

  if (source === 'PLL_DIV2') {
    if (cfg.source !== 'PLL') {
      return {
        modeled: true,
        mhz: null,
        reason: '当前 SYSCLK 不是 PLL，HAL rcc::init 不会打开 PLL（PLLCLK÷2 无时钟）',
      }
    }
    const pllOut = computeClock(spec, cfg).pllOutMhz
    return pllOut !== null && pllOut > 0
      ? { modeled: true, mhz: pllOut / 2 }
      : { modeled: true, mhz: null, reason: '当前 PLL 参数无法算出有效 PLLCLK' }
  }

  // 数据声明了本模块未建模的变体（如 V307 的 PLL2/PLL3/XT1）：如实报错，不静默取 0。
  return { modeled: false, mhz: null }
}

/** 单个 MCO 实例的解析结果（启用判定之外的全部事实）。 */
export interface McoResolution {
  id: string
  /** 数据声明的源 */
  source: string
  /** 数据声明的可选源（params.source.options） */
  sourceOptions: string[]
  /** 已分配给 MCO 的 AF 引脚；未分配为 null */
  pin: string | null
  remap: number | null
  /** 实际输出 MHz；null = 无输出/不可用 */
  outputMhz: number | null
  /** 名义上限 MHz */
  maxMhz: number
  /** 当前配置是否可生成（源已声明且可用/为 NO_CLK，引脚已分配且无问题） */
  available: boolean
  /** 配置问题（error 级；空数组 = 可用） */
  problems: Conflict[]
}

/** 解析一个 MCO 实例；id 不是数据的 MCO 实例时返回 null。 */
export function resolveMco(config: ProjectConfig, data: DeviceData, id: string): McoResolution | null {
  const desc = findPeripheralDescriptor(data.peripherals, id)
  if (!isMcoDescriptor(desc)) return null

  const usage = derivePeripheralUsage(config, data).find((u) => u.id === id)
  if (!usage) return null
  const sourceOptions = (desc.params.source?.options ?? []).map(String)
  const source = typeof usage.params.source === 'string' ? usage.params.source : ''
  const declared = sourceOptions.includes(source)
  const [role] = desc.coreRoles
  const signal = `${id}_${role?.toUpperCase() ?? 'MCO'}`
  const pin = usage.pins.find((entry) => entry.role === role)?.pin ?? null
  const remap = usage.remap
  const clock = declared ? sourceClock(config, data, source) : { modeled: false, mhz: null }
  const problems = onChipParamConflicts(desc, usage.params)

  if (!declared) {
    if (!problems.some((issue) => issue.parameter === 'source')) {
      problems.push({
        code: 'PERIPHERAL_PARAM_INVALID',
        level: 'error',
        message: `${id} 的 MCO 源 ${source} 不在数据声明的可选源内（${sourceOptions.join('/') || '未声明'}）`,
        peripheral: id,
        parameter: 'source',
      })
    }
  } else if (!clock.modeled) {
    // 数据声明了本模块未建模的变体（如 V307 的 PLL2/PLL3/XT1）：如实报错，不静默取 0。
    problems.push({
      code: 'MCO_SOURCE_UNAVAILABLE',
      level: 'error',
      message: `${id} 的 MCO 源 ${source} 尚未建模（本模块支持 ${MCO_SOURCE_KINDS.join('/')}）`,
      peripheral: id,
      parameter: 'source',
    })
  } else if (clock.mhz === null && clock.reason) {
    problems.push({
      code: 'MCO_SOURCE_UNAVAILABLE',
      level: 'error',
      message: `${id} 的 MCO 源 ${source} 当前不可用：${clock.reason}`,
      peripheral: id,
      parameter: 'source',
    })
  } else if (clock.mhz !== null && clock.mhz > MCO_NOMINAL_MAX_MHZ + 1e-9) {
    problems.push({
      code: 'MCO_RATE_EXCEEDED',
      level: 'error',
      message: `${id} 的 MCO 源 ${source} 输出 ${formatMcoMhz(clock.mhz)}，超过引脚名义上限 ${MCO_NOMINAL_MAX_MHZ}MHz（HAL 把 MCO 引脚配成 AF 推挽 50MHz 档）`,
      peripheral: id,
      parameter: 'source',
    })
  }

  // 引脚：HAL Mco::new 必须拿到引脚单例；未分配（仅显式启用）时无法生成。
  // 引脚是否属于 MCO 的 remap 表由通用 remap 规则（peripheralRules）报 REMAP_UNDEFINED，此处不重复。
  if (pin === null) {
    const hintPin = Object.values(desc.remaps[0]?.roles ?? {})[0]
    problems.push({
      code: 'REMAP_UNDEFINED',
      level: 'error',
      message: `${id} 已启用 MCO 但未分配 ${signal} 引脚${hintPin ? `（如 ${hintPin}）` : ''}，HAL Mco::new 需要引脚单例`,
      peripheral: id,
      pins: hintPin ? [hintPin] : undefined,
    })
  } else if (!desc.remaps.some((route) => route.remap === remap && route.roles[role] === pin)) {
    problems.push({
      code: 'REMAP_MISMATCH',
      level: 'error',
      message: `${id} remap=${remap} 不支持 ${signal}@${pin}`,
      peripheral: id,
      pins: [pin],
    })
  }

  return {
    id,
    source,
    sourceOptions,
    pin,
    remap,
    outputMhz: clock.mhz,
    maxMhz: MCO_NOMINAL_MAX_MHZ,
    // NO_CLK 是合法档（无输出），其余必须算得出频率才算可用。
    available: declared && clock.modeled && (source === 'NO_CLK' || clock.mhz !== null) && problems.length === 0,
    problems,
  }
}

/** 已启用的 MCO 实例 id（显式启用 ∨ 已把 <id>_MCO 分配给 AF 引脚，由 derivePeripheralUsage 统一判定）。 */
export function enabledMcoIds(config: ProjectConfig, data: DeviceData): string[] {
  return derivePeripheralUsage(config, data)
    .filter((usage) => usage.enabled && isMcoDescriptor(findPeripheralDescriptor(data.peripherals, usage.id)))
    .map((usage) => usage.id)
}

/**
 * MCO 配置问题（冲突阶段单一来源，由 conflicts/index.ts 注册）：源不可用/超名义上限/缺引脚
 * 均为 error，阻止导出。未启用的实例不检查；没有 MCO 数据的芯片返回空数组。
 */
export function mcoIssues(config: ProjectConfig, data: DeviceData): Conflict[] {
  const out: Conflict[] = []
  for (const id of enabledMcoIds(config, data)) {
    const resolved = resolveMco(config, data, id)
    if (resolved) out.push(...resolved.problems)
  }
  return out
}

export function mcoReadouts(config: ProjectConfig, data: DeviceData, id: string): { label: string; value: string }[] {
  const resolved = resolveMco(config, data, id)
  if (!resolved) return []
  return [
    { label: '输出频率', value: resolved.outputMhz === null ? '—' : formatMcoMhz(resolved.outputMhz) },
    { label: '名义上限', value: `${resolved.maxMhz}MHz（GPIO 50MHz 档）` },
  ]
}
