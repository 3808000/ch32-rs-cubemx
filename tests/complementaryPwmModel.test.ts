import { describe, expect, it } from 'vitest'
import { computeClock, defaultClock, presetToConfig } from '@/model/clock'
import { buildClockTree } from '@/model/clock/tree'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { deadTimeSetting, resolveComplementaryPwm } from '@/model/peripherals/complementaryPwm'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { peripheralReadouts } from '@/model/peripherals/readouts'
import { preflight } from '@/model/preflight'
import type { PinAssignment, ProjectConfig } from '@/model/types'

const chip = 'CH32V203C8T6'
const data = getDeviceData(chip)
const tim = findPeripheralDescriptor(data.peripherals, 'TIM1')!
const clock = presetToConfig(data.clock, data.clock.presets.find(p => p.id === '96MHZ_HSI')!, defaultClock(data.clock))
const af = (pin: string, signal: string, remap = 0): PinAssignment =>
  ({ pin, mode: 'AF', function: signal, remap, params: {} })
const primary = af('PA8', 'TIM1_CH1')
const secondary = af('PB13', 'TIM1_CH1N')
function project(params: Record<string, string | number> = {}, pins = [primary, secondary]): ProjectConfig {
  return {
    version: 1, chip, clock, projectName: 'advanced-timer', naming: { prefix: '' }, hal: { rev: '' },
    pins, peripherals: { TIM1: { enabled: true, params: { opMode: 'complementary', ...params } } },
    features: { embassy: false, debugPrint: false },
  }
}
function resolve(config: ProjectConfig) {
  const usage = derivePeripheralUsage(config, data).find(u => u.id === tim.id)!
  return resolveComplementaryPwm(config, data, tim, usage)
}

describe('高级定时器死区编码', () => {
  it.each([
    [0, 0, 1, 0], [127, 127, 1, 127], [128, 128, 1, 128], [129, 130, 1, 129],
    [255, 256, 1, 192], [260, 260, 2, 129], [505, 508, 2, 191],
    [511, 512, 1, 224], [1008, 1008, 1, 255], [1009, 1016, 4, 191],
    [2016, 2016, 2, 255], [2017, 2048, 4, 224], [4032, 4032, 4, 255],
  ])('请求 %i 个输入时钟时选择首个不短于请求的档位', (request, ticks, divider, dtg) => {
    expect(deadTimeSetting(100_000_000, request * 10)).toEqual({ ticks, divider, dtg, actualNs: ticks * 10 })
  })
  it('拒绝超范围、非整数以及无效时钟', () => {
    for (const ns of [-1, 0.5, NaN, 40321, Infinity]) expect(deadTimeSetting(100_000_000, ns)).toBeNull()
    expect(deadTimeSetting(0, 0)).toBeNull()
  })
  it('APB2 定时器 48 MHz，改变 PSC 不改变死区', () => {
    const config = project({ deadTimeNs: 501, frequencyHz: 100, dutyPercent: 0.01 })
    expect(resolve(config).plan).toMatchObject({
      clock: 48_000_000, deadTimeTicks: 25, period: { prescaler: 7, maxDuty: 60000 },
      channels: [{ channel: 1, compare: 6 }],
    })
    expect(peripheralReadouts(config, data, 'TIM1')).toContainEqual({
      label: '实际死区', value: '520.833 ns（25 个时钟）',
    })
  })
})

describe('TIM1 互补输出和生成前检查', () => {
  it('TIM1 只跟随 APB2 定时器域，两个总线预分频可不同', () => {
    const config = project()
    config.clock = { ...clock, apb1: 2, apb2: 8 }
    const tree = buildClockTree(data.clock, config.clock, computeClock(data.clock, config.clock))
    expect(tree.nodes.find(n => n.label === 'TIM1')).toMatchObject({ inputClockLabel: 'PCLK2', outMhz: 24 })
    expect(tree.nodes.find(n => n.label === 'TIM2–4')).toMatchObject({ inputClockLabel: 'PCLK1', outMhz: 96 })
    expect(resolve(config).plan).toMatchObject({
      clock: 24_000_000, period: { maxDuty: 1200 }, deadTimeTicks: 12,
    })
  })

  it('TIM1 更新模式使用独立的 TIM1_UP 向量，普通 PWM 不产生互补输出', () => {
    const config = project({ opMode: 'update' }, [])
    config.interrupts = [{ irq: 'TIM2', enabled: true, priority: 2 }]
    expect(preflight(config, data).errors.some(e => e.code === 'TIMER_IRQ_REQUIRED')).toBe(true)
    config.interrupts = [{ irq: 'TIM1_UP', enabled: true, priority: 2 }]
    const update = generateProject(config, data)
    expect(update.errors).toEqual([])
    expect(update.files.find(f => f.path.endsWith('/mod.rs'))!.content).toContain('TIM1_UP =>')
    const pwm = generateProject(project({ opMode: 'pwm' }, [primary]), data)
    expect(pwm.errors).toEqual([])
    expect(pwm.files.find(f => f.path.endsWith('/pwm.rs'))!.content).toContain('init_tim1')
    expect(pwm.files.some(f => f.path.endsWith('/complementary_pwm.rs'))).toBe(false)
  })

  it('默认 CH1，TIM2 被 Embassy 占用也允许使用 TIM1', () => {
    const config = project()
    config.features.embassy = true
    expect(preflight(config, data).errors).toEqual([])
    expect(resolve(config).plan).toMatchObject({
      frequencyHz: 20000, deadTimeTicks: 24, actualDeadTimeNs: 500,
      channels: [{ channel: 1, main: 'PA8', complementary: 'PB13', compare: 1200 }],
    })
    expect(preflight(config, data, { clock: false }).errors.some(e => e.code === 'TARGET_FEATURE_UNSUPPORTED')).toBe(true)
  })
  it('只导出所选通道的参数，隐藏值在配置中保留，0% 和 100% 分别映射到两个端点', () => {
    const config = project({ pairs: 'CH2+CH3', dutyPercent: -1, duty2Percent: 0, duty3Percent: 100 }, [
      af('PA9', 'TIM1_CH2', 1), af('PB0', 'TIM1_CH2N', 1), af('PA10', 'TIM1_CH3', 1), af('PB1', 'TIM1_CH3N', 1),
    ])
    const result = generateProject(config, data, { htmlReport: true })
    expect(result.errors).toEqual([])
    expect(resolve(config).plan?.channels.map(c => c.compare)).toEqual([0, 2400])
    for (const name of ['README.md', 'report.html']) {
      const report = result.files.find(f => f.path === name)!.content
      expect(report).toContain('pairs=CH2+CH3')
      expect(report).not.toContain('dutyPercent=')
    }
    const saved = JSON.parse(result.files.find(f => f.path === 'cube.json')!.content)
    expect(saved.peripherals.TIM1.params.dutyPercent).toBe(-1)
  })
  it.each([
    ['REMAP_UNDEFINED', project({}, [primary])],
    ['REMAP_MISMATCH', project({}, [primary, af('PA7', 'TIM1_CH1N', 1)])],
    ['PIN_CONSUMED_TWICE', project({}, [af('PA8', 'RCC_MCO'), secondary])],
    ['TIMER_MODE_CONFLICT', project({}, [primary, secondary, af('PA9', 'TIM1_CH2')])],
    ['TIMER_MODE_CONFLICT', project({}, [primary, secondary, af('PA9', 'TIM1_CH2'), af('PB14', 'TIM1_CH2N')])],
    ['PERIPHERAL_PARAM_INVALID', project({ pairs: 'CH4' })],
    ['PERIPHERAL_PARAM_INVALID', project({ deadTimeNs: -1 })],
    ['PERIPHERAL_PARAM_INVALID', project({ deadTimeNs: 84001 })],
    ['PERIPHERAL_PARAM_INVALID', project({ deadTimeNs: 10.5 })],
    ['PERIPHERAL_PARAM_INVALID', project({ dutyPercent: 1 })],
    ['PERIPHERAL_PARAM_INVALID', project({ dutyPercent: 99 })],
    ['PERIPHERAL_PARAM_INVALID', project({ dutyPercent: 0.01, deadTimeNs: 0 })],
    ['PERIPHERAL_PARAM_INVALID', project({ frequencyHz: 48000001 })],
    ['PERIPHERAL_PARAM_INVALID', project({ frequencyHz: 1000000 })],
  ] as const)('阻止无效配置 %s', (code, config) => {
    expect(preflight(config, data).errors.some(e => e.code === code)).toBe(true)
    const result = generateProject(config, data)
    expect(result.errors.some(e => e.code === code)).toBe(true)
    expect(result.files).toEqual([])
  })
})
