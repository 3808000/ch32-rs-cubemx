// M21 PWM 领域模型：共享 AF 片内描述/推导 + SimplePwm floor 公式真值 + 诊断/读数。
// HAL 真值基线 ch32-hal a0863eb（docs/HAL_API_NOTES.md §23）：
// period_registers（边沿对齐 PWM）ticks=floor(clock/freq)、PSC=floor((ticks-1)/(2^bits-1))、
// ARR=floor(ticks/(PSC+1))-1、max_duty=ARR+1；V203 TIM2=GPTM 16-bit、计数时钟 APB1 定时器域。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { findPeripheralDescriptor, planActivationPins, roleKeysOf } from '@/model/peripherals/descriptor'
import { pwmDutyCompare, pwmIssues, pwmReadouts, pwmRegisters, pwmTimerClockHz } from '@/model/peripherals/pwm'
import { HAL_REV } from '@/model/codegen/halRev'
import type { DeviceData, OnChipPeripheralInstance, ProjectConfig } from '@/model/types'

const data = getDeviceData('CH32V203C8T6')

function presetConfig(presetId: string): ProjectConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)!
  return {
    version: 1,
    chip: data.chip.chip,
    projectName: 'pwm-model-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
  }
}

const base = presetConfig('144MHZ_HSI')

/** TIM2 PWM 启用 + PA0 AF（remap0 真值）；overrides 覆盖引脚/外设/特性。 */
function withPwm(overrides: Partial<ProjectConfig> = {}, params: Record<string, string | number | boolean> = {}): ProjectConfig {
  return {
    ...base,
    pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} }],
    peripherals: { TIM2: { enabled: true, params } },
    ...overrides,
  }
}

/** 通用性夹具：同一份 V203 时钟/引脚数据，换一颗“声明出来的”定时器（无芯片名分支）。 */
function syntheticTimerData(instanceId = 'TIM5', pin = 'PB0'): DeviceData {
  const signal = `${instanceId}_CH1`
  const inst: OnChipPeripheralInstance = {
    id: instanceId,
    driver: 'timer',
    categoryKey: 'timers',
    clockSource: 'APB1_TIMER',
    coreRoles: ['ch1'],
    remaps: [{ remap: 0, roles: { ch1: pin } }],
    params: {
      frequencyHz: { kind: 'number', integer: true, label: 'PWM 频率 (Hz)', default: 1000, min: 1 },
      dutyPercent: { kind: 'number', label: '占空比 (%)', default: 25, min: 0, max: 100 },
    },
  }
  return {
    ...data,
    remap: { ...data.remap, entries: [...data.remap.entries, { pin, signal, remap: 0 }] },
    peripherals: { ...data.peripherals, onChip: [...(data.peripherals.onChip ?? []), inst] },
  }
}

describe('共享 AF 片内描述（M21 契约）', () => {
  it('TIM2 描述：driver=timer、pinModel=af、Timers 分类、coreRoles 与 remap 角色表', () => {
    expect(findPeripheralDescriptor(data.peripherals, 'TIM2')).toMatchObject({
      kind: 'onChip',
      driver: 'timer',
      pinModel: 'af',
      categoryKey: 'timers',
      categoryLabel: 'Timers',
      coreRoles: ['ch1'],
      clockSource: 'APB1_TIMER',
      remaps: [{ remap: 0, roles: { ch1: 'PA0' } }],
      params: {
        frequencyHz: { default: 1000, integer: true, min: 1 },
        dutyPercent: { default: 25, min: 0, max: 100 },
      },
    })
  })

  it('RCC MCO 描述：pinModel=af、coreRoles=[mco]、RCC_MCO@PA8 remap0', () => {
    expect(findPeripheralDescriptor(data.peripherals, 'RCC')).toMatchObject({
      kind: 'onChip',
      driver: 'mco',
      pinModel: 'af',
      coreRoles: ['mco'],
      remaps: [{ remap: 0, roles: { mco: 'PA8' } }],
    })
  })

  it('IWDG 无引脚行为保持：pinModel=none、System 分类、无 remap/coreRoles', () => {
    expect(findPeripheralDescriptor(data.peripherals, 'IWDG')).toMatchObject({
      kind: 'onChip',
      driver: 'iwdg',
      pinModel: 'none',
      categoryKey: 'system',
      categoryLabel: 'System',
      coreRoles: [],
      remaps: [],
      clockSource: 'LSI',
    })
  })

  it('roleKeysOf：片内 AF 取 remap 角色并集；固定类别不变', () => {
    const tim2 = findPeripheralDescriptor(data.peripherals, 'TIM2')!
    const rcc = findPeripheralDescriptor(data.peripherals, 'RCC')!
    const usart1 = findPeripheralDescriptor(data.peripherals, 'USART1')!
    expect(roleKeysOf(tim2)).toEqual(['ch1', 'ch2'])
    expect(roleKeysOf(rcc)).toEqual(['mco'])
    expect(roleKeysOf(usart1)).toEqual(['tx', 'rx', 'cts', 'rts', 'ck'])
  })

  it('planActivationPins：片内 AF 实例按 coreRoles 产出信号名；无引脚片内实例为空', () => {
    const tim2 = findPeripheralDescriptor(data.peripherals, 'TIM2')!
    const rcc = findPeripheralDescriptor(data.peripherals, 'RCC')!
    const iwdg = findPeripheralDescriptor(data.peripherals, 'IWDG')!
    expect(planActivationPins(tim2.kind, tim2.id, { ch1: 'PA0' }, tim2.coreRoles)).toEqual([
      { role: 'ch1', pin: 'PA0', signal: 'TIM2_CH1' },
    ])
    expect(planActivationPins(rcc.kind, rcc.id, { mco: 'PA8' }, rcc.coreRoles)).toEqual([
      { role: 'mco', pin: 'PA8', signal: 'RCC_MCO' },
    ])
    expect(planActivationPins(iwdg.kind, iwdg.id, {}, iwdg.coreRoles)).toEqual([])
    // 旧式类别形式兼容：USART 缺省核心角色不变
    expect(planActivationPins('usart', 'USART1', { tx: 'PA9', rx: 'PA10' })).toEqual([
      { role: 'tx', pin: 'PA9', signal: 'USART1_TX' },
      { role: 'rx', pin: 'PA10', signal: 'USART1_RX' },
    ])
  })
})

describe('derivePeripheralUsage：片内 AF 实例与 USART 同路径', () => {
  it('显式启用（无引脚）：enabled、remap 取第一档、参数默认值归并', () => {
    const u = derivePeripheralUsage(withPwm({ pins: [] }), data).find((x) => x.id === 'TIM2')!
    expect(u).toMatchObject({
      category: 'onChip',
      enabled: true,
      remap: 0,
      pins: [],
      params: { frequencyHz: 1000, dutyPercent: 25 },
    })
  })

  it('AF 引脚推导启用：TIM2_CH1@PA0 → role ch1、remap0', () => {
    const config = { ...base, pins: [{ pin: 'PA0', mode: 'AF' as const, function: 'TIM2_CH1', remap: 0, params: {} }] }
    const u = derivePeripheralUsage(config, data).find((x) => x.id === 'TIM2')!
    expect(u).toMatchObject({
      enabled: true,
      remap: 0,
      pins: [{ role: 'ch1', pin: 'PA0', signal: 'TIM2_CH1' }],
    })
  })

  it('RCC_MCO@PA8 推导启用；IWDG 仍仅显式启用且无引脚', () => {
    const config: ProjectConfig = {
      ...base,
      pins: [{ pin: 'PA8', mode: 'AF', function: 'RCC_MCO', remap: 0, params: {} }],
      peripherals: { IWDG: { enabled: true, params: {} } },
    }
    const usages = derivePeripheralUsage(config, data)
    expect(usages.find((x) => x.id === 'RCC')).toMatchObject({
      enabled: true,
      remap: 0,
      pins: [{ role: 'mco', pin: 'PA8', signal: 'RCC_MCO' }],
    })
    expect(usages.find((x) => x.id === 'IWDG')).toMatchObject({ enabled: true, remap: null, pins: [] })
  })

  it('通用性：任意声明出来的定时器实例（TIM5@PB0）走同一条推导路径', () => {
    const synth = syntheticTimerData()
    const config: ProjectConfig = {
      ...base,
      pins: [{ pin: 'PB0', mode: 'AF', function: 'TIM5_CH1', remap: 0, params: {} }],
    }
    const u = derivePeripheralUsage(config, synth).find((x) => x.id === 'TIM5')!
    expect(u).toMatchObject({ enabled: true, remap: 0, pins: [{ role: 'ch1', pin: 'PB0', signal: 'TIM5_CH1' }] })
    expect(pwmIssues(config, synth)).toEqual([])
  })
})

describe('pwmRegisters：HAL period_registers floor 公式真值（16/32-bit）', () => {
  it('144MHz/1kHz（V203 TIM2 默认）：PSC=2 ARR=47999 maxDuty=48000 实际 1kHz', () => {
    expect(pwmRegisters(144_000_000, 1000)).toEqual({
      prescaler: 2,
      reload: 47999,
      maxDuty: 48000,
      actualHz: 1000,
    })
  })

  it('ticks ≤ 65535 时 PSC=0；不整除时实际频率为精确有理值', () => {
    expect(pwmRegisters(48_000_000, 1000)).toMatchObject({ prescaler: 0, reload: 47999, actualHz: 1000 })
    const regs = pwmRegisters(8_000_000, 3000)!
    expect(regs).toMatchObject({ prescaler: 0, reload: 2665 })
    expect(regs.actualHz).toBeCloseTo(8_000_000 / 2666, 6)
  })

  it('低频大 ticks：PSC 按 floor((ticks-1)/65535) 进位', () => {
    const regs = pwmRegisters(144_000_000, 1)!
    expect(regs.prescaler).toBe(2197)
    expect(regs.reload).toBe(65513)
    expect(regs.actualHz).toBeCloseTo(144_000_000 / (2198 * 65514), 9)
  })

  it('32-bit 打点（GPTM32 同公式）：144MHz/1Hz 无需预分频', () => {
    expect(pwmRegisters(144_000_000, 1, 32)).toEqual({
      prescaler: 0,
      reload: 143_999_999,
      maxDuty: 144_000_000,
      actualHz: 1,
    })
  })

  it('边界：freq=clock → ARR=0 maxDuty=1；freq>clock → null（HAL assert ticks>0）', () => {
    expect(pwmRegisters(144_000_000, 144_000_000)).toMatchObject({ prescaler: 0, reload: 0, maxDuty: 1 })
    expect(pwmRegisters(144_000_000, 144_000_001)).toBeNull()
  })

  it('PSC u16 上界：ticks=65536×65535 可表示，再大一个计数即 null', () => {
    expect(pwmRegisters(65536 * 65535, 1)).toMatchObject({ prescaler: 65535, reload: 65534 })
    expect(pwmRegisters(65536 * 65535 + 1, 1)).toBeNull()
  })

  it.each([0, -5, 1.5, Number.NaN])('非法频率 %s → null', (freq) => {
    expect(pwmRegisters(144_000_000, freq)).toBeNull()
  })

  it('非法计数时钟（0/负/NaN）→ null', () => {
    expect(pwmRegisters(0, 1000)).toBeNull()
    expect(pwmRegisters(-1, 1000)).toBeNull()
    expect(pwmRegisters(Number.NaN, 1000)).toBeNull()
  })
})

describe('pwmDutyCompare / pwmTimerClockHz', () => {
  it('占空比比较值 floor：0%→0、100%→maxDuty、小数向下取整', () => {
    expect(pwmDutyCompare(25, 48000)).toBe(12000)
    expect(pwmDutyCompare(0, 48000)).toBe(0)
    expect(pwmDutyCompare(100, 48000)).toBe(48000)
    expect(pwmDutyCompare(33.3, 999)).toBe(332)
  })

  it('APB1 定时器域：预分频=1 等于 PCLK1，÷4 时 ×2（96MHz 预设 → 48MHz）', () => {
    expect(pwmTimerClockHz(base, data, 'APB1_TIMER')).toBe(144_000_000)
    expect(pwmTimerClockHz(presetConfig('96MHZ_HSI'), data, 'APB1_TIMER')).toBe(48_000_000)
    expect(pwmTimerClockHz(base, data, 'APB2_TIMER')).toBe(144_000_000)
    expect(pwmTimerClockHz(base, data)).toBeNull()
  })

  it('非定时器域引用 / 无效时钟 → null（不编造频率）', () => {
    expect(pwmTimerClockHz(base, data, 'LSI')).toBeNull()
    const broken = { ...base, clock: { ...base.clock!, source: 'PLL', pllSource: 'HSE', hxtalMhz: 0 } }
    expect(pwmTimerClockHz(broken, data, 'APB1_TIMER')).toBeNull()
  })
})

describe('pwmIssues：UI 与生成同源诊断', () => {
  it('合法 blocking 配置（PA0 remap0、1kHz、25%）无诊断', () => {
    expect(pwmIssues(withPwm(), data)).toEqual([])
  })

  it('embassy 时基占用 TIM2（time-driver-tim2）→ TIMER_RUNTIME_CONFLICT', () => {
    const config = withPwm({ features: { embassy: true, debugPrint: false } })
    const issues = pwmIssues(config, data)
    expect(issues).toContainEqual(expect.objectContaining({
      code: 'TIMER_RUNTIME_CONFLICT',
      level: 'error',
      peripheral: 'TIM2',
    }))
    expect(issues[0].message).toContain('time-driver-tim2')
  })

  it('缺 CH1 引脚 → REMAP_UNDEFINED（无法生成初始化代码）', () => {
    const issues = pwmIssues(withPwm({ pins: [] }), data)
    expect(issues).toContainEqual(expect.objectContaining({
      code: 'REMAP_UNDEFINED',
      level: 'error',
      peripheral: 'TIM2',
    }))
    expect(issues[0].message).toContain('CH1')
  })

  it('引脚与外设 remap 表不一致（PA15 只在 remap1/3）→ REMAP_MISMATCH', () => {
    const config = withPwm({
      pins: [{ pin: 'PA15', mode: 'AF', function: 'TIM2_CH1', remap: 1, params: {} }],
    })
    expect(pwmIssues(config, data)).toContainEqual(expect.objectContaining({
      code: 'REMAP_MISMATCH',
      level: 'error',
      peripheral: 'TIM2',
      pins: ['PA15'],
    }))
  })

  it.each([0, 1.5, '1000', true, Number.NaN])('非法频率 %s → PERIPHERAL_PARAM_INVALID(frequencyHz)', (freq) => {
    const issues = pwmIssues(withPwm({}, { frequencyHz: freq }), data)
    expect(issues).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_PARAM_INVALID',
      level: 'error',
      peripheral: 'TIM2',
      parameter: 'frequencyHz',
    }))
  })

  it.each([-1, 101, Number.NaN, '25'])('非法占空比 %s → PERIPHERAL_PARAM_INVALID(dutyPercent)', (duty) => {
    expect(pwmIssues(withPwm({}, { dutyPercent: duty }), data)).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_PARAM_INVALID',
      level: 'error',
      peripheral: 'TIM2',
      parameter: 'dutyPercent',
    }))
  })

  it('频率高于计数时钟（floor 公式 ticks<1）→ 参数错误而非假代码', () => {
    const issues = pwmIssues(withPwm({}, { frequencyHz: 200_000_000 }), data)
    expect(issues).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_PARAM_INVALID',
      parameter: 'frequencyHz',
    }))
    expect(issues.find((c) => c.parameter === 'frequencyHz')!.message).toContain('144 MHz')
  })

  it('未启用不诊断；IWDG/RCC 不属于 PWM 诊断范围', () => {
    const disabled = withPwm({ pins: [], peripherals: { TIM2: { enabled: false, params: { frequencyHz: 0 } } } })
    expect(pwmIssues(disabled, data)).toEqual([])
    const others: ProjectConfig = {
      ...base,
      peripherals: {
        IWDG: { enabled: true, params: { timeoutUs: 0 } },
        RCC: { enabled: true, params: {} },
      },
      pins: [{ pin: 'PA8', mode: 'AF', function: 'RCC_MCO', remap: 0, params: {} }],
    }
    expect(pwmIssues(others, data)).toEqual([])
  })
})

describe('pwmReadouts：只读运行读数（不编造数值）', () => {
  it('合法配置给出时钟域/计数时钟/实际频率/占空比/PSC-ARR 五行', () => {
    expect(pwmReadouts(withPwm(), data, 'TIM2')).toEqual([
      { label: '时钟域', value: 'APB1_TIMER' },
      { label: '计数时钟', value: '144 MHz' },
      { label: '实际频率', value: '1 kHz' },
      { label: '占空比', value: '25 %（12000/48000）' },
      { label: 'PSC/ARR', value: '2 / 47999' },
    ])
  })

  it('未启用实例按默认参数给出名义读数（激活前可预览）', () => {
    expect(pwmReadouts(base, data, 'TIM2')).toEqual(pwmReadouts(withPwm(), data, 'TIM2'))
  })

  it('参数非法时只保留可确定的时钟行，不给出频率/占空比', () => {
    const rows = pwmReadouts(withPwm({}, { frequencyHz: 0 }), data, 'TIM2')
    expect(rows).toEqual([
      { label: '时钟域', value: 'APB1_TIMER' },
      { label: '计数时钟', value: '144 MHz' },
    ])
  })

  it('以比较值计算实际占空比，并且忽略无效参数的读数', () => {
    expect(pwmReadouts(withPwm({}, { frequencyHz: 144_000_000, dutyPercent: 25 }), data, 'TIM2'))
      .toContainEqual({ label: '占空比', value: '0 %（0/1）' })
    expect(pwmReadouts(withPwm({}, { dutyPercent: '25' }), data, 'TIM2').map((row) => row.label))
      .toEqual(['时钟域', '计数时钟'])
  })

  it('非 PWM 实例返回空数组（IWDG/USART/未知 id）', () => {
    expect(pwmReadouts(base, data, 'IWDG')).toEqual([])
    expect(pwmReadouts(base, data, 'USART1')).toEqual([])
    expect(pwmReadouts(base, data, 'TIM3')).toEqual([])
  })

  it('96MHz 预设（APB1÷4 → 定时器域 48MHz）读数随时钟模型变化', () => {
    const config = { ...withPwm(), clock: presetConfig('96MHZ_HSI').clock }
    expect(pwmReadouts(config, data, 'TIM2')).toContainEqual({ label: '计数时钟', value: '48 MHz' })
    expect(pwmReadouts(config, data, 'TIM2')).toContainEqual({ label: 'PSC/ARR', value: '0 / 47999' })
  })
})
