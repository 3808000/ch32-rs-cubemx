// M21：RCC MCO 模型（源可用性 / 实际输出 / 名义上限 / 读数）单元测试。
// 数据取自 V203 真实器件数据（RCC onChip 条目 + 时钟预设），HAL 事实见 model/peripherals/mco.ts 文件头。
import { describe, expect, it } from 'vitest'
import { getDeviceData } from '@/model/device'
import { computeClock, defaultClock, mergeClockConfig, presetToConfig } from '@/model/clock'
import { checkConflicts } from '@/model/conflicts'
import {
  MCO_NOMINAL_MAX_MHZ,
  enabledMcoIds,
  mcoIssues,
  mcoReadouts,
  resolveMco,
} from '@/model/peripherals/mco'
import type { ClockConfig, Conflict, DeviceData, PinAssignment, ProjectConfig } from '@/model/types'

const V203 = 'CH32V203C8T6'
const data = getDeviceData(V203)
const mcoPin: PinAssignment = { pin: 'PA8', mode: 'AF', function: 'RCC_MCO', remap: 0, params: {} }

function clockOf(presetId: string): ClockConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)
  if (!preset) throw new Error(`V203 缺预设 ${presetId}`)
  return presetToConfig(data.clock, preset, defaultClock(data.clock))
}

/** 48MHz SYSCLK：HSI 8MHz × mul 6（HAL 只在 source=PLL 时打开 PLL）。 */
const sysclk48: ClockConfig = {
  source: 'PLL',
  pllSource: 'HSI',
  pll: { prediv: 1, mul: 6 },
  ahb: 1,
  apb1: 1,
  apb2: 1,
}

function configOf(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip: V203,
    projectName: 'mco-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: '' },
    ...overrides,
  }
}

/** 选源 + 可选 AF 引脚 / 显式启用。 */
function mcoConfig(
  source: string,
  options: { pin?: boolean; enabled?: boolean; clock?: ClockConfig } = {},
): ProjectConfig {
  return configOf({
    pins: options.pin === false ? [] : [mcoPin],
    clock: options.clock ?? defaultClock(data.clock),
    peripherals: {
      RCC: {
        enabled: options.enabled ?? true,
        params: { source },
      },
    },
  })
}

/** 克隆 V203 数据并改写 RCC 条目（用于数据形状/未建模源等边界）。 */
function patchedData(patch: (entry: Record<string, unknown>) => void): DeviceData {
  const clone = structuredClone(data) as DeviceData
  const entries = (clone.peripherals.onChip ?? []) as unknown as Record<string, unknown>[]
  const entry = entries.find((item) => item.id === 'RCC')
  if (!entry) throw new Error('V203 数据缺 RCC onChip 条目')
  patch(entry)
  return clone
}

/** 冲突层（含通用 ParamSpec 规则）的 MCO 相关条目。 */
function conflictsOf(config: ProjectConfig): Conflict[] {
  return checkConflicts(config, data, []).filter((conflict) => conflict.peripheral === 'RCC')
}

describe('CH32V203 MCO 数据契约与启用判定', () => {
  it('RCC 以 onChip+remaps+coreRoles 声明，源枚举逐字对应 HAL McoSource', () => {
    const entry = (data.peripherals.onChip ?? []).find((item) => item.id === 'RCC') as unknown as {
      driver: string
      coreRoles: string[]
      remaps: { remap: number; roles: Record<string, string> }[]
      params: { source: { options: string[]; default: string } }
    }
    expect(entry).toMatchObject({
      driver: 'mco',
      coreRoles: ['mco'],
      remaps: [{ remap: 0, roles: { mco: 'PA8' } }],
      params: { source: { default: 'HSI' } },
    })
    // metapac rcc_v3 的 Mco 变体（V203 可用的 4 档；PLL2/PLL3*/XT1 属 d8c）
    expect(entry.params.source.options).toEqual(['HSI', 'SYSCLK', 'HSE', 'PLL_DIV2'])
    expect(MCO_NOMINAL_MAX_MHZ).toBe(50)
  })

  it('显式启用与 AF 赋值是同一件事；默认工程不启用 MCO', () => {
    expect(enabledMcoIds(configOf(), data)).toEqual([])
    expect(mcoIssues(configOf(), data)).toEqual([])
    expect(enabledMcoIds(mcoConfig('HSI'), data)).toEqual(['RCC'])
    expect(enabledMcoIds(configOf({ pins: [mcoPin] }), data)).toEqual(['RCC'])
    // AF 赋值（未写 peripherals 状态）同样启用 → 源取数据缺省 HSI，且无问题
    const afOnly = configOf({ pins: [mcoPin], clock: defaultClock(data.clock) })
    expect(mcoIssues(afOnly, data)).toEqual([])
    expect(resolveMco(afOnly, data, 'RCC')).toMatchObject({ pin: 'PA8', remap: 0, source: 'HSI', outputMhz: 8 })
  })

  it('默认 HSI 显示 8MHz 输出与名义上限', () => {
    const config = configOf({ pins: [mcoPin], clock: defaultClock(data.clock) })
    expect(mcoIssues(config, data)).toEqual([])
    expect(mcoReadouts(config, data, 'RCC')).toEqual([
      { label: '输出频率', value: '8MHz' },
      { label: '名义上限', value: '50MHz（GPIO 50MHz 档）' },
    ])
  })

  it('显式启用但未分配引脚 → 缺引脚错误（提示数据约定的输出引脚）', () => {
    const issues = mcoIssues(mcoConfig('HSI', { pin: false }), data)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'REMAP_UNDEFINED', level: 'error', peripheral: 'RCC', pins: ['PA8'] })
    expect(issues[0].message).toContain('RCC_MCO')
  })

  it('拒绝与 PA8 路径不匹配的 remap', () => {
    const config = mcoConfig('HSI')
    config.peripherals!.RCC.remap = 2
    expect(mcoIssues(config, data)).toMatchObject([{ code: 'REMAP_MISMATCH', pins: ['PA8'] }])
  })

  it('没有 MCO 数据的芯片不产生问题/读数', () => {
    for (const chip of ['CH32V003F4P6', 'CH32V307VCT6']) {
      const device = getDeviceData(chip)
      const config = configOf({ chip, pins: [mcoPin], peripherals: { RCC: { enabled: true, params: {} } } })
      expect(enabledMcoIds(config, device)).toEqual([])
      expect(mcoIssues(config, device)).toEqual([])
      expect(mcoReadouts(config, device, 'RCC')).toEqual([])
      expect(resolveMco(config, device, 'RCC')).toBeNull()
    }
    // 非 MCO 实例（IWDG）不返回读数
    expect(mcoReadouts(configOf({ pins: [mcoPin] }), data, 'IWDG')).toEqual([])
  })
})

describe('MCO 源可用性与名义上限', () => {
  it('HSI 恒可用（HAL 不关闭 HSI），与 SYSCLK 频率无关', () => {
    const config = mcoConfig('HSI', { clock: clockOf('144MHZ_HSI') })
    expect(mcoIssues(config, data)).toEqual([])
    expect(resolveMco(config, data, 'RCC')?.outputMhz).toBe(8)
  })

  it('SYSCLK 受限：144MHz 超 50MHz 名义上限', () => {
    const issues = mcoIssues(mcoConfig('SYSCLK', { clock: clockOf('144MHZ_HSI') }), data)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'MCO_RATE_EXCEEDED', level: 'error', peripheral: 'RCC', parameter: 'source' })
    expect(issues[0].message).toContain('144MHz')
    expect(issues[0].message).toContain('50MHz')
  })

  it('SYSCLK 48MHz（PLL HSI ×6）通过，读数与 computeClock 一致', () => {
    const config = mcoConfig('SYSCLK', { clock: sysclk48 })
    expect(mcoIssues(config, data)).toEqual([])
    expect(resolveMco(config, data, 'RCC')?.outputMhz).toBe(48)
    expect(mcoReadouts(config, data, 'RCC')).toContainEqual({ label: '输出频率', value: '48MHz' })
  })

  it('HSE 源只在时钟配置使用 HSE 时可用（HAL 不会主动打开 HSE）', () => {
    const off = mcoIssues(mcoConfig('HSE'), data)
    expect(off).toHaveLength(1)
    expect(off[0].code).toBe('MCO_SOURCE_UNAVAILABLE')
    expect(off[0].message).toContain('HSE')
    expect(resolveMco(mcoConfig('HSE'), data, 'RCC')?.outputMhz).toBeNull()

    const on = mcoConfig('HSE', { clock: clockOf('144MHZ_HSE') })
    expect(mcoIssues(on, data)).toEqual([])
    expect(resolveMco(on, data, 'RCC')?.outputMhz).toBe(8)
  })

  it('PLL_DIV2 只在 SYSCLK 走 PLL 时可用；144MHz PLL 的 ÷2 超上限', () => {
    const off = mcoIssues(mcoConfig('PLL_DIV2'), data)
    expect(off).toHaveLength(1)
    expect(off[0].message).toContain('PLL')

    const over = mcoIssues(mcoConfig('PLL_DIV2', { clock: clockOf('144MHZ_HSI') }), data)
    expect(over).toHaveLength(1)
    expect(over[0].message).toContain('72MHz')
  })

  it('声明但未建模源如实报错；未声明源归通用参数规则（不重复报）', () => {
    // 数据声明了本模块未建模的变体（如 V307 的 PLL2）：如实报错而不是静默按 0 输出
    const withPll2 = patchedData((entry) => {
      const params = entry.params as { source: { options: string[] } }
      params.source.options = [...params.source.options, 'PLL2']
    })
    const issues = mcoIssues(mcoConfig('PLL2'), withPll2)
    expect(issues).toHaveLength(1)
    expect(issues[0]).toMatchObject({ code: 'MCO_SOURCE_UNAVAILABLE', parameter: 'source' })
    expect(issues[0].message).toContain('尚未建模')

    const bad = mcoConfig('XT1')
    expect(mcoIssues(bad, data)).toHaveLength(1)
    expect(conflictsOf(bad).filter((c) => c.peripheral === 'RCC' && c.parameter === 'source')).toHaveLength(1)
    expect(conflictsOf(bad).find((c) => c.peripheral === 'RCC')).toMatchObject({
      code: 'PERIPHERAL_PARAM_INVALID',
    })
    expect(resolveMco(bad, data, 'RCC')).toMatchObject({ available: false, outputMhz: null })
  })

  it('未启用时不校验（停用的实例不阻止导出）', () => {
    const config = mcoConfig('SYSCLK', { clock: clockOf('144MHZ_HSI'), pin: false, enabled: false })
    expect(enabledMcoIds(config, data)).toEqual([])
    expect(mcoIssues(config, data)).toEqual([])
  })
})

describe('SYSCLK 上限以现有时钟计算为准（不另立频率表）', () => {
  /** V203 可达的时钟配置：默认档 + 各预设 + PLL 倍频全档（HSI 源，prediv 1）。 */
  const mulOptions = data.clock.pll!.params.find((param) => param.key === 'mul')!.options
  const configs: ClockConfig[] = [
    defaultClock(data.clock),
    ...data.clock.presets.map((preset) => presetToConfig(data.clock, preset, defaultClock(data.clock))),
    ...mulOptions.map((mul) => ({
      source: 'PLL',
      pllSource: 'HSI',
      pll: { prediv: 1, mul },
      ahb: 1,
      apb1: 1,
      apb2: 1,
    })),
  ]

  it('SYSCLK 通过/超限严格等于 computeClock().sysclkMhz 与名义上限的比较', () => {
    const below = new Set<number>()
    for (const clock of configs) {
      const mhz = computeClock(data.clock, mergeClockConfig(data.clock, clock)).sysclkMhz
      const rates = mcoIssues(mcoConfig('SYSCLK', { clock }), data).filter((issue) => issue.code === 'MCO_RATE_EXCEEDED')
      expect(rates).toHaveLength(mhz > MCO_NOMINAL_MAX_MHZ ? 1 : 0)
      expect(resolveMco(mcoConfig('SYSCLK', { clock }), data, 'RCC')?.outputMhz).toBe(mhz)
      if (mhz <= MCO_NOMINAL_MAX_MHZ) below.add(mhz)
    }
    // V203 HSI 8MHz × mul 下可达且不超 50MHz 的最高 SYSCLK：48MHz（×6）。
    expect(Math.max(...below)).toBe(48)
    expect([...below].sort((a, b) => a - b)).toEqual([8, 16, 24, 32, 40, 48])
  })

  it('PLL_DIV2 同样按计算值限幅，且仅在 SYSCLK 走 PLL 时可用', () => {
    for (const clock of configs) {
      if (clock.source !== 'PLL') {
        expect(mcoIssues(mcoConfig('PLL_DIV2', { clock }), data).map((issue) => issue.code)).toEqual([
          'MCO_SOURCE_UNAVAILABLE',
        ])
        continue
      }
      const half = computeClock(data.clock, mergeClockConfig(data.clock, clock)).pllOutMhz! / 2
      const rates = mcoIssues(mcoConfig('PLL_DIV2', { clock }), data).filter(
        (issue) => issue.code === 'MCO_RATE_EXCEEDED',
      )
      expect(rates).toHaveLength(half > MCO_NOMINAL_MAX_MHZ ? 1 : 0)
      expect(resolveMco(mcoConfig('PLL_DIV2', { clock }), data, 'RCC')?.outputMhz).toBe(half)
    }
    // 144MHz HSI（144MHZ_HSI 预设）的 ÷2 = 72MHz 超限；96MHz 的 ÷2 = 48MHz 可用。
    expect(mcoIssues(mcoConfig('PLL_DIV2', { clock: clockOf('96MHZ_HSI') }), data)).toEqual([])
  })

  it('HSI 输出与默认 SYSCLK 同为 8MHz（默认配置可用；HSI 恒开由 HAL init 保证）', () => {
    const config = mcoConfig('HSI')
    const defaultSysclk = computeClock(data.clock, mergeClockConfig(data.clock, defaultClock(data.clock))).sysclkMhz
    expect(defaultSysclk).toBe(8)
    expect(mcoIssues(config, data)).toEqual([])
    expect(resolveMco(config, data, 'RCC')?.outputMhz).toBe(defaultSysclk)
  })
})