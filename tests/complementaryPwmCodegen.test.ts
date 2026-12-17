// M21.3 TIM1 互补 PWM 生成：锁定 HAL a0863eb ComplementaryPwm + PwmPin + ComplementaryPwmPin。
// 覆盖任意通道组合、remap、一次死区 ticks、全部 set_duty 后 enable、CCR 预装载、
// 插件契约与非法/非 complementary 配置门禁。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { resolveComplementaryPwm } from '@/model/peripherals/complementaryPwm'
import { renderComplementaryPwm, COMPLEMENTARY_PWM_PLUGIN } from '@/model/codegen/complementaryPwm'
import { CH32_PERIPHERAL_PLUGINS } from '@/model/codegen/ch32PeripheralPlugins'
import { collectPeripheralDiagnostics, renderPeripheralPlugins } from '@/model/codegen/peripheralPlugins'
import type { PeripheralCodegenContext } from '@/model/codegen/peripheralPlugins'
import { HAL_REV } from '@/model/codegen/halRev'
import { DEFAULT_SELECTION } from '@/model/types'
import type { DeviceData, PinAssignment, ProjectConfig } from '@/model/types'

const data = getDeviceData('CH32V203C8T6')

function presetConfig(presetId: string): ProjectConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)!
  return {
    version: 1,
    chip: data.chip.chip,
    projectName: 'complementary-pwm-codegen-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
  }
}

const base = presetConfig('144MHZ_HSI')

const PIN_ROWS = {
  0: { CH1: ['PA8', 'PB13'], CH2: ['PA9', 'PB14'], CH3: ['PA10', 'PB15'] },
  1: { CH1: ['PA8', 'PA7'], CH2: ['PA9', 'PB0'], CH3: ['PA10', 'PB1'] },
} as const

function pinsFor(pairs: string, remap: 0 | 1 = 0): PinAssignment[] {
  return pairs.split('+').flatMap((name) => {
    const [main, comp] = PIN_ROWS[remap][name as 'CH1' | 'CH2' | 'CH3']
    const ch = name.slice(2)
    return [
      { pin: main, mode: 'AF' as const, function: `TIM1_CH${ch}`, remap, params: {} },
      { pin: comp, mode: 'AF' as const, function: `TIM1_CH${ch}N`, remap, params: {} },
    ]
  })
}

function withComp(
  overrides: Partial<ProjectConfig> = {},
  params: Record<string, string | number | boolean> = {},
  pairs = 'CH1',
  remap: 0 | 1 = 0,
): ProjectConfig {
  return {
    ...base,
    pins: pinsFor(pairs, remap),
    peripherals: {
      TIM1: {
        enabled: true,
        remap,
        params: {
          opMode: 'complementary',
          frequencyHz: 20000,
          pairs,
          deadTimeNs: 500,
          dutyPercent: 50,
          duty2Percent: 50,
          duty3Percent: 50,
          ...params,
        },
      },
    },
    ...overrides,
  }
}

function contextOf(config: ProjectConfig, device: DeviceData = data): PeripheralCodegenContext {
  return {
    config,
    data: device,
    selection: DEFAULT_SELECTION,
    usages: derivePeripheralUsage(config, device),
    embassy: config.features?.embassy ?? false,
    base: '',
  }
}

function planOf(config: ProjectConfig, device: DeviceData = data) {
  const desc = findPeripheralDescriptor(device.peripherals, 'TIM1')!
  const usage = derivePeripheralUsage(config, device).find((u) => u.id === 'TIM1')!
  return resolveComplementaryPwm(config, device, desc, usage).plan!
}

describe('renderComplementaryPwm：TIM1 互补 PWM', () => {
  it('默认 CH1：输出 complementary_pwm.rs、Generated.tim1 字段与 HAL 构造', () => {
    const config = withComp()
    const mod = renderComplementaryPwm(config, derivePeripheralUsage(config, data), data)!
    expect(mod.file.path).toBe('src/generated/complementary_pwm.rs')
    expect(mod.module).toBe('complementary_pwm')
    expect(mod.fields).toEqual([
      {
        name: 'tim1',
        type: 'complementary_pwm::Tim1',
        call: 'complementary_pwm::init_tim1(p.TIM1, p.PA8, p.PB13)',
      },
    ])
    expect(mod.irqs).toEqual([])
    const src = mod.file.content
    expect(src).toContain('use ch32_hal as hal;')
    expect(src).toContain(
      "pub type Tim1 = hal::timer::complementary_pwm::ComplementaryPwm<'static, hal::peripherals::TIM1>;",
    )
    expect(src).toContain('let ch1 = hal::timer::simple_pwm::PwmPin::new_ch1::<0>(ch1);')
    expect(src).toContain(
      'let ch1n = hal::timer::complementary_pwm::ComplementaryPwmPin::new_ch1::<0>(ch1n);',
    )
    expect(src).toContain('hal::timer::complementary_pwm::ComplementaryPwm::new(')
    expect(src).toContain('Some(ch1), Some(ch1n), None, None, None, None, None')
    expect(src).toContain('hal::time::Hertz(20_000)')
    expect(src).toContain('hal::timer::low_level::CountingMode::EdgeAlignedUp')
  })

  it('死区一次精确传 ticks；全部 set_duty 后再 enable；更新事件装载 CCR 预装载', () => {
    const config = withComp({}, { pairs: 'CH1+CH2+CH3', deadTimeNs: 500 }, 'CH1+CH2+CH3')
    const plan = planOf(config)
    const src = renderComplementaryPwm(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src.match(/pwm\.set_dead_time\(/g)).toHaveLength(1)
    expect(src).toContain(`pwm.set_dead_time(${plan.deadTimeTicks});`)
    expect(plan.channels).toHaveLength(3)
    for (const ch of plan.channels) {
      expect(src).toContain(`pwm.set_duty(hal::timer::Channel::Ch${ch.channel}, ${ch.compare});`)
      expect(src).toContain(`pwm.enable(hal::timer::Channel::Ch${ch.channel});`)
    }
    expect(src.match(/pwm\.set_duty\(/g)).toHaveLength(3)
    expect(src.match(/pwm\.enable\(/g)).toHaveLength(3)
    const deadAt = src.indexOf('pwm.set_dead_time(')
    const firstDuty = src.indexOf('pwm.set_duty(')
    const lastDuty = src.lastIndexOf('pwm.set_duty(')
    const firstEnable = src.indexOf('pwm.enable(')
    expect(deadAt).toBeLessThan(firstDuty)
    expect(lastDuty).toBeLessThan(firstEnable)
    // 构造函数启动后 OCxPE 才开启：在 set_duty 后再次设频触发 UG 装载 CCR 预装载
    const between = src.slice(firstDuty, firstEnable)
    expect(between).toContain('pwm.set_frequency(hal::time::Hertz(20_000));')
    expect(src).not.toContain('set_duty(hal::timer::Channel::Ch4')
    expect(src).not.toContain('Handler<')
    expect(src).not.toContain('bind_interrupts')
  })

  it('任意通道组合：CH2 仅占 ch2/ch2n；CH1+CH3 按通道升序且槽位正确', () => {
    const ch2 = withComp({}, { pairs: 'CH2', duty2Percent: 25 }, 'CH2')
    const ch2Plan = planOf(ch2)
    const ch2Mod = renderComplementaryPwm(ch2, derivePeripheralUsage(ch2, data), data)!
    expect(ch2Mod.file.content).toContain('None, None, Some(ch2), Some(ch2n), None, None, None')
    expect(ch2Mod.fields).toEqual([
      {
        name: 'tim1',
        type: 'complementary_pwm::Tim1',
        call: 'complementary_pwm::init_tim1(p.TIM1, p.PA9, p.PB14)',
      },
    ])
    expect(ch2Mod.file.content).toContain(
      `pwm.set_duty(hal::timer::Channel::Ch2, ${ch2Plan.channels[0].compare});`,
    )

    const ch13 = withComp({}, { pairs: 'CH1+CH3', dutyPercent: 20, duty3Percent: 80 }, 'CH1+CH3')
    const ch13Plan = planOf(ch13)
    const ch13Mod = renderComplementaryPwm(ch13, derivePeripheralUsage(ch13, data), data)!
    expect(ch13Mod.file.content).toContain('Some(ch1), Some(ch1n), None, None, Some(ch3), Some(ch3n), None')
    expect(ch13Mod.fields[0].call).toBe(
      'complementary_pwm::init_tim1(p.TIM1, p.PA8, p.PB13, p.PA10, p.PB15)',
    )
    expect(ch13Mod.file.content).toContain(`pwm.set_duty(hal::timer::Channel::Ch1, ${ch13Plan.channels[0].compare});`)
    expect(ch13Mod.file.content).toContain(`pwm.set_duty(hal::timer::Channel::Ch3, ${ch13Plan.channels[1].compare});`)
    expect(ch13Mod.file.content).not.toContain('new_ch2')
  })

  it('remap 1：生成对应引脚与 ::<1> 路由', () => {
    const config = withComp({}, { pairs: 'CH1+CH2+CH3' }, 'CH1+CH2+CH3', 1)
    const mod = renderComplementaryPwm(config, derivePeripheralUsage(config, data), data)!
    const src = mod.file.content
    expect(src).toContain('PwmPin::new_ch1::<1>(ch1)')
    expect(src).toContain('ComplementaryPwmPin::new_ch1::<1>(ch1n)')
    expect(src).toContain('PwmPin::new_ch2::<1>(ch2)')
    expect(src).toContain('ComplementaryPwmPin::new_ch2::<1>(ch2n)')
    expect(src).toContain('PwmPin::new_ch3::<1>(ch3)')
    expect(src).toContain('ComplementaryPwmPin::new_ch3::<1>(ch3n)')
    expect(mod.fields[0].call).toBe(
      'complementary_pwm::init_tim1(p.TIM1, p.PA8, p.PA7, p.PA9, p.PB0, p.PA10, p.PB1)',
    )
  })

  it('确定性：同一配置两次渲染逐字节一致', () => {
    const config = withComp()
    const usages = derivePeripheralUsage(config, data)
    expect(renderComplementaryPwm(config, usages, data)!.file.content).toBe(
      renderComplementaryPwm(config, usages, data)!.file.content,
    )
  })
})

describe('renderComplementaryPwm：模式与真值门禁', () => {
  it('非 complementary（PWM / update）、未启用、无 TIM1 器件不产出', () => {
    const pwm = withComp({
      pins: [{ pin: 'PA8', mode: 'AF', function: 'TIM1_CH1', remap: 0, params: {} }],
      peripherals: { TIM1: { enabled: true, params: { opMode: 'pwm', frequencyHz: 20000, dutyPercent: 50 } } },
    })
    expect(renderComplementaryPwm(pwm, derivePeripheralUsage(pwm, data), data)).toBeNull()
    const update = withComp({
      pins: [],
      peripherals: { TIM1: { enabled: true, params: { opMode: 'update', frequencyHz: 20000 } } },
    })
    expect(renderComplementaryPwm(update, derivePeripheralUsage(update, data), data)).toBeNull()
    const disabled = withComp({
      pins: [],
      peripherals: { TIM1: { enabled: false, params: { opMode: 'complementary' } } },
    })
    expect(renderComplementaryPwm(disabled, derivePeripheralUsage(disabled, data), data)).toBeNull()
    const v003 = getDeviceData('CH32V003F4P6')
    expect(renderComplementaryPwm(withComp(), derivePeripheralUsage(withComp(), v003), v003)).toBeNull()
  })

  it('缺互补引脚 / 非法 pairs / 非法频率不产出假 HAL', () => {
    const missing = withComp({ pins: pinsFor('CH1').slice(0, 1) })
    expect(renderComplementaryPwm(missing, derivePeripheralUsage(missing, data), data)).toBeNull()
    const badPairs = withComp({}, { pairs: 'CH4' }, 'CH1')
    expect(renderComplementaryPwm(badPairs, derivePeripheralUsage(badPairs, data), data)).toBeNull()
    const badFreq = withComp({}, { frequencyHz: 200_000_000 })
    expect(renderComplementaryPwm(badFreq, derivePeripheralUsage(badFreq, data), data)).toBeNull()
  })
})

describe('COMPLEMENTARY_PWM_PLUGIN：插件契约与注册', () => {
  it('enabled 恒真；render 贡献文件/模块/字段，无 IRQ 与 validate', () => {
    const ctx = contextOf(withComp())
    expect(COMPLEMENTARY_PWM_PLUGIN.enabled(ctx)).toBe(true)
    const out = renderPeripheralPlugins([COMPLEMENTARY_PWM_PLUGIN], ctx)
    expect(out.files.map((f) => f.path)).toEqual(['src/generated/complementary_pwm.rs'])
    expect(out.modules).toEqual(['complementary_pwm'])
    expect(out.fields).toEqual([
      {
        name: 'tim1',
        type: 'complementary_pwm::Tim1',
        call: 'complementary_pwm::init_tim1(p.TIM1, p.PA8, p.PB13)',
      },
    ])
    expect(out.irqs).toEqual([])
    expect(out.diagnostics).toEqual([])
    expect(collectPeripheralDiagnostics([COMPLEMENTARY_PWM_PLUGIN], ctx)).toEqual([])
  })

  it('已注册进 CH32 插件表；base 前缀透传到文件路径', () => {
    expect(CH32_PERIPHERAL_PLUGINS).toContain(COMPLEMENTARY_PWM_PLUGIN)
    const ctx = { ...contextOf(withComp()), base: 'crates/v3f/' }
    const out = renderPeripheralPlugins([COMPLEMENTARY_PWM_PLUGIN], ctx)
    expect(out.files[0].path).toBe('crates/v3f/src/generated/complementary_pwm.rs')
  })
})
