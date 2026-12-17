// M21 PWM 生成：renderPwm / PWM_PLUGIN 逐字 HAL API、真值门禁与确定性。
// HAL 真值基线 ch32-hal a0863eb（docs/HAL_API_NOTES.md §23、examples/ch32v103/src/bin/pwm.rs）：
// PwmPin::new_ch1::<REMAP> / SimplePwm::new(peri, Some(ch1), None, None, None, Hertz, CountingMode)
// / set_duty(Channel::Ch1, ccr) / enable(Channel::Ch1)。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { generateProject } from '@/model/codegen'
import { renderPwm, PWM_PLUGIN } from '@/model/codegen/pwm'
import { collectPeripheralDiagnostics, renderPeripheralPlugins } from '@/model/codegen/peripheralPlugins'
import type { PeripheralCodegenContext } from '@/model/codegen/peripheralPlugins'
import { HAL_REV } from '@/model/codegen/halRev'
import { DEFAULT_SELECTION } from '@/model/types'
import type { DeviceData, OnChipPeripheralInstance, ProjectConfig } from '@/model/types'

const data = getDeviceData('CH32V203C8T6')

function presetConfig(presetId: string): ProjectConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)!
  return {
    version: 1,
    chip: data.chip.chip,
    projectName: 'pwm-codegen-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
  }
}

const base = presetConfig('144MHZ_HSI')

function withPwm(overrides: Partial<ProjectConfig> = {}, params: Record<string, string | number | boolean> = {}): ProjectConfig {
  return {
    ...base,
    pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} }],
    peripherals: { TIM2: { enabled: true, params } },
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

/** 双通道通用夹具：同一份 V203 数据声明 ch1/ch2 两角色（验证多通道槽位，无芯片分支）。 */
function dualChannelData(): DeviceData {
  const inst: OnChipPeripheralInstance = {
    id: 'TIM5',
    driver: 'timer',
    categoryKey: 'timers',
    clockSource: 'APB1_TIMER',
    coreRoles: ['ch1', 'ch2'],
    remaps: [{ remap: 0, roles: { ch1: 'PB0', ch2: 'PB1' } }],
    params: {
      frequencyHz: { kind: 'number', integer: true, default: 1000, min: 1 },
      dutyPercent: { kind: 'number', default: 25, min: 0, max: 100 },
    },
  }
  return {
    ...data,
    remap: {
      ...data.remap,
      entries: [
        ...data.remap.entries,
        { pin: 'PB0', signal: 'TIM5_CH1', remap: 0 },
        { pin: 'PB1', signal: 'TIM5_CH2', remap: 0 },
      ],
    },
    peripherals: { ...data.peripherals, onChip: [...(data.peripherals.onChip ?? []), inst] },
  }
}

describe('renderPwm：逐字 HAL API 与聚合字段', () => {
  it('默认 1kHz/25%：PwmPin remap0、SimplePwm 四槽位、Hertz/CountingMode、set_duty/enable', () => {
    const config = withPwm()
    const mod = renderPwm(config, derivePeripheralUsage(config, data), data)!
    expect(mod.file.path).toBe('src/generated/pwm.rs')
    expect(mod.module).toBe('pwm')
    expect(mod.irqs).toEqual([])
    const src = mod.file.content
    expect(src).toContain("pub type Tim2 = hal::timer::simple_pwm::SimplePwm<'static, hal::peripherals::TIM2>;")
    expect(src).toContain('pub fn init_tim2(peri: hal::Peri<\'static, hal::peripherals::TIM2>, ch1: hal::Peri<\'static, hal::peripherals::PA0>) -> Tim2')
    expect(src).toContain('let ch1 = hal::timer::simple_pwm::PwmPin::new_ch1::<0>(ch1);')
    expect(src).toContain('Some(ch1), None, None, None')
    expect(src).toContain('hal::time::Hertz(1_000)')
    expect(src).toContain('hal::timer::low_level::CountingMode::EdgeAlignedUp')
    // 144MHz/1kHz → PSC=2 ARR=47999 maxDuty=48000；25% → 12000
    expect(src).toContain('pwm.set_duty(hal::timer::Channel::Ch1, 12000);')
    expect(src).toContain('pwm.enable(hal::timer::Channel::Ch1);')
    expect(mod.fields).toEqual([
      { name: 'tim2', type: 'pwm::Tim2', call: 'pwm::init_tim2(p.TIM2, p.PA0)' },
    ])
  })

  it('占空比 0/100 与频率下划线分组：比较值 0 / maxDuty', () => {
    const zero = renderPwm(withPwm({}, { dutyPercent: 0 }), derivePeripheralUsage(withPwm({}, { dutyPercent: 0 }), data), data)!
    expect(zero.file.content).toContain('pwm.set_duty(hal::timer::Channel::Ch1, 0);')
    const full = withPwm({}, { frequencyHz: 20_000, dutyPercent: 100 })
    const mod = renderPwm(full, derivePeripheralUsage(full, data), data)!
    expect(mod.file.content).toContain('hal::time::Hertz(20_000)')
    // 144MHz/20kHz → ticks=7200 PSC=0 ARR=7199 maxDuty=7200
    expect(mod.file.content).toContain('pwm.set_duty(hal::timer::Channel::Ch1, 7200);')
  })

  it('确定性：同一配置两次渲染逐字节一致', () => {
    const config = withPwm()
    const usages = derivePeripheralUsage(config, data)
    expect(renderPwm(config, usages, data)!.file.content).toBe(renderPwm(config, usages, data)!.file.content)
  })

  it('未启用 / 无 PWM 声明 → null（不产出文件）', () => {
    const disabled = withPwm({ pins: [], peripherals: { TIM2: { enabled: false, params: {} } } })
    expect(renderPwm(disabled, derivePeripheralUsage(disabled, data), data)).toBeNull()
    expect(renderPwm(base, derivePeripheralUsage(base, data), data)).toBeNull()
    const v003 = getDeviceData('CH32V003F4P6')
    expect(renderPwm(base, derivePeripheralUsage(base, v003), v003)).toBeNull()
  })

  it('IWDG 同时启用不互相干扰：pwm.rs 只含 TIM2', () => {
    const config = withPwm({
      peripherals: { TIM2: { enabled: true, params: {} }, IWDG: { enabled: true, params: {} } },
    })
    const mod = renderPwm(config, derivePeripheralUsage(config, data), data)!
    expect(mod.file.content).toContain('init_tim2')
    expect(mod.file.content).not.toContain('IWDG')
    expect(mod.fields).toHaveLength(1)
  })

  it('多通道声明（ch1+ch2）：槽位 Some(ch1), Some(ch2)，逐通道 set_duty/enable', () => {
    const device = dualChannelData()
    const config: ProjectConfig = {
      ...base,
      pins: [
        { pin: 'PB0', mode: 'AF', function: 'TIM5_CH1', remap: 0, params: {} },
        { pin: 'PB1', mode: 'AF', function: 'TIM5_CH2', remap: 0, params: {} },
      ],
      peripherals: { TIM5: { enabled: true, params: {} } },
    }
    const mod = renderPwm(config, derivePeripheralUsage(config, device), device)!
    expect(mod.file.content).toContain('Some(ch1), Some(ch2), None, None')
    expect(mod.file.content).toContain('PwmPin::new_ch2::<0>(ch2)')
    expect(mod.file.content).toContain('pwm.set_duty(hal::timer::Channel::Ch2, 12000);')
    expect(mod.fields[0].call).toBe('pwm::init_tim5(p.TIM5, p.PB0, p.PB1)')
  })
})

describe('renderPwm：真值门禁（非法配置不产出假 HAL）', () => {
  it.each([
    ['缺 CH1 引脚', (c: ProjectConfig) => ({ ...c, pins: [] })],
    ['频率高于计数时钟', (c: ProjectConfig) => ({ ...c, peripherals: { TIM2: { enabled: true, params: { frequencyHz: 200_000_000 } } } })],
    ['频率非整数', (c: ProjectConfig) => ({ ...c, peripherals: { TIM2: { enabled: true, params: { frequencyHz: 1000.5 } } } })],
    ['占空比越界', (c: ProjectConfig) => ({ ...c, peripherals: { TIM2: { enabled: true, params: { dutyPercent: 101 } } } })],
    ['引脚不在外设 remap 表（PA15 remap1）', (c: ProjectConfig) => ({ ...c, pins: [{ pin: 'PA15', mode: 'AF' as const, function: 'TIM2_CH1', remap: 1, params: {} }] })],
    ['锁定引脚 remap 与实例档位不一致', (c: ProjectConfig) => ({ ...c, pins: [{ pin: 'PA0', mode: 'AF' as const, function: 'TIM2_CH1', remap: 2, params: {} }], peripherals: { TIM2: { enabled: true, params: {}, remap: 0 } } })],
    ['embassy 时基占用 TIM2', (c: ProjectConfig) => ({ ...c, features: { embassy: true, debugPrint: false } })],
  ])('%s → null', (_name, mutate) => {
    const config = mutate(withPwm())
    expect(renderPwm(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })

  it('引脚被 GPIO 占用（非 AF）→ 缺角色引脚，不渲染', () => {
    const config = withPwm({ pins: [{ pin: 'PA0', mode: 'OUTPUT', params: {} }] })
    expect(renderPwm(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })
})

describe('PWM_PLUGIN：插件契约', () => {
  it('enabled 恒真（片内实例由数据与启停决定）；render 贡献文件/模块/字段', () => {
    const ctx = contextOf(withPwm())
    expect(PWM_PLUGIN.enabled(ctx)).toBe(true)
    const out = renderPeripheralPlugins([PWM_PLUGIN], ctx)
    expect(out.files.map((f) => f.path)).toEqual(['src/generated/pwm.rs'])
    expect(out.modules).toEqual(['pwm'])
    expect(out.fields).toEqual([{ name: 'tim2', type: 'pwm::Tim2', call: 'pwm::init_tim2(p.TIM2, p.PA0)' }])
    expect(out.irqs).toEqual([])
    expect(out.diagnostics).toEqual([])
  })

  it('未启用时 render 无贡献；阻断诊断走统一 conflict 注册（插件不重复 validate）', () => {
    const ctx = contextOf(base)
    const out = renderPeripheralPlugins([PWM_PLUGIN], ctx)
    expect(out.files).toEqual([])
    expect(out.modules).toEqual([])
    expect(collectPeripheralDiagnostics([PWM_PLUGIN], ctx)).toEqual([])
  })

  it('base 前缀（双核 workspace 路径）透传到文件路径', () => {
    const ctx = { ...contextOf(withPwm()), base: 'crates/v3f/' }
    const out = renderPeripheralPlugins([PWM_PLUGIN], ctx)
    expect(out.files[0].path).toBe('crates/v3f/src/generated/pwm.rs')
  })
})

it('PWM 导出必须保留用于计算计数时钟的时钟配置', () => {
  const config = withPwm({}, { frequencyHz: 10_000_000 })
  const result = generateProject(config, data, { clock: false })
  expect(result.files).toEqual([])
  expect(result.errors).toMatchObject([{ code: 'TARGET_FEATURE_UNSUPPORTED', peripheral: 'TIM2' }])
})
