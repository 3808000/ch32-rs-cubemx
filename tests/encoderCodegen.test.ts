// M21.3 TIM2 编码器模式生成：锁定 HAL a0863eb + timer_v3 PAC。
// 覆盖低层 Timer 配置（SMS=3/TI1/TI2 直连非反相/滤波/PSC+ARR 生效）、GPIO 输入所有权、
// AFIO 路由、接口 count/is_downcounting/reset、非法/非 encoder 配置不出假 HAL。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { renderEncoder, ENCODER_PLUGIN } from '@/model/codegen/encoder'
import { collectPeripheralDiagnostics, renderPeripheralPlugins } from '@/model/codegen/peripheralPlugins'
import type { PeripheralCodegenContext } from '@/model/codegen/peripheralPlugins'
import { HAL_REV } from '@/model/codegen/halRev'
import { DEFAULT_SELECTION } from '@/model/types'
import type { DeviceData, ProjectConfig } from '@/model/types'

const data = getDeviceData('CH32V203C8T6')

function presetConfig(presetId: string): ProjectConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)!
  return {
    version: 1,
    chip: data.chip.chip,
    projectName: 'encoder-codegen-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
  }
}

const base = presetConfig('144MHZ_HSI')

function withEncoder(
  overrides: Partial<ProjectConfig> = {},
  params: Record<string, string | number | boolean> = {},
): ProjectConfig {
  return {
    ...base,
    pins: [
      { pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} },
      { pin: 'PA1', mode: 'AF', function: 'TIM2_CH2', remap: 0, params: {} },
    ],
    peripherals: {
      TIM2: {
        enabled: true,
        params: { opMode: 'encoder', encoderPull: 'None', encoderFilter: 0, ...params },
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

describe('renderEncoder：TIM2 正交编码器模式', () => {
  it('输出 encoder.rs、Generated.tim2 字段，不开 IRQ 绑定', () => {
    const config = withEncoder()
    const mod = renderEncoder(config, derivePeripheralUsage(config, data), data)!
    expect(mod.file.path).toBe('src/generated/encoder.rs')
    expect(mod.module).toBe('encoder')
    expect(mod.fields).toEqual([
      { name: 'tim2', type: 'encoder::Tim2', call: 'encoder::init_tim2(p.TIM2, p.PA0, p.PA1)' },
    ])
    expect(mod.irqs).toEqual([])
  })

  it('GPIO 输入持有所有权并使用配置上拉；写入 TIM2 remap 0 的 AFIO 路由', () => {
    const config = withEncoder({}, { encoderPull: 'Up', encoderFilter: 5 })
    const src = renderEncoder(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('use ch32_hal as hal;')
    expect(src).toContain("pub struct Tim2 {")
    expect(src).toContain("    timer: hal::timer::low_level::Timer<'static, hal::peripherals::TIM2>,")
    expect(src).toContain("    _ch1: hal::gpio::Input<'static>,")
    expect(src).toContain("    _ch2: hal::gpio::Input<'static>,")
    expect(src).toContain("ch1: hal::Peri<'static, impl Channel1Pin<hal::peripherals::TIM2, 0>>")
    expect(src).toContain("ch2: hal::Peri<'static, impl Channel2Pin<hal::peripherals::TIM2, 0>>")
    expect(src).toContain('let _ch1 = hal::gpio::Input::new(ch1, hal::gpio::Pull::Up);')
    expect(src).toContain('let _ch2 = hal::gpio::Input::new(ch2, hal::gpio::Pull::Up);')
    expect(src).toContain('hal::pac::AFIO.pcfr1().modify(|w| w.set_tim2_rm(0));')
  })

  it('固定正交双相 SMS=3、直连 TI1/TI2 非反相、滤波两路一致', () => {
    const config = withEncoder({}, { encoderFilter: 6 })
    const src = renderEncoder(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('let timer = hal::timer::low_level::Timer::new(peri);')
    expect(src).toContain('w.set_sms(3)')
    expect(src).toContain('for channel in [Channel::Ch1, Channel::Ch2]')
    expect(src).toContain('timer.set_input_ti_selection(channel, InputTISelection::Normal);')
    expect(src).toContain('timer.set_input_capture_mode(channel, InputCaptureMode::Rising);')
    expect(src).toContain('FilterValue::from_bits(6)')
    expect(src).toContain('timer.set_input_capture_filter(channel, filter);')
    expect(src).not.toContain('InputCaptureMode::Falling')
  })

  it('16 位满量程：写 PSC=0 / ARR=0xffff 并经 UG 生效后启动计数、关闭 IRQ 使能', () => {
    const config = withEncoder()
    const src = renderEncoder(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('regs.psc().write_value(0);')
    expect(src).toContain('regs.atrlr().write_value(0xffff);')
    expect(src).toContain('r.set_urs(hal::pac::timer::vals::Urs::COUNTERONLY)')
    expect(src).toContain('regs.swevgr().write(|r| r.set_ug(true));')
    expect(src).toContain('timer.clear_update_interrupt();')
    expect(src).toContain('timer.start();')
    expect(src).not.toContain('enable_update_interrupt')
    expect(src).not.toContain('Handler<')
    expect(src).not.toContain('bind_interrupts')
    expect(src).not.toContain('frequencyHz')
    expect(src).not.toContain('dutyPercent')
    const init = src.slice(src.indexOf('pub fn init_tim2'))
    const order = ['Timer::new(peri)', 'regs.atrlr().write_value(0xffff)', 'set_sms(3)', 'timer.start()']
    for (let i = 1; i < order.length; i++) {
      expect(init.indexOf(order[i - 1])).toBeLessThan(init.indexOf(order[i]))
    }
  })

  it('接口：count() 返回 16 位计数，is_downcounting() 读 DIR，reset() 清计数', () => {
    const config = withEncoder()
    const src = renderEncoder(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('pub fn count(&self) -> u16 {')
    expect(src).toContain('self.timer.regs_gp16().cnt().read()')
    expect(src).toContain('pub fn is_downcounting(&self) -> bool {')
    expect(src).toContain('hal::pac::timer::vals::Dir::DOWN')
    expect(src).toContain('pub fn reset(&self) {')
    expect(src).toContain('self.timer.reset();')
    expect(src.match(/Timer::new\(/g)).toHaveLength(1)
    expect(src).not.toContain('steal')
  })

  it('确定性：同一配置两次渲染逐字节一致', () => {
    const config = withEncoder()
    const usages = derivePeripheralUsage(config, data)
    expect(renderEncoder(config, usages, data)!.file.content).toBe(
      renderEncoder(config, usages, data)!.file.content,
    )
  })
})

describe('renderEncoder：模式与真值门禁', () => {
  it('非 encoder（PWM / update）、未启用、无 encoder 器件不产出', () => {
    const pwm = withEncoder({
      peripherals: { TIM2: { enabled: true, params: { opMode: 'pwm', frequencyHz: 1000, dutyPercent: 25 } } },
    })
    expect(renderEncoder(pwm, derivePeripheralUsage(pwm, data), data)).toBeNull()
    const update = withEncoder({
      peripherals: { TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 1000 } } },
    })
    expect(renderEncoder(update, derivePeripheralUsage(update, data), data)).toBeNull()
    const disabled = withEncoder({
      pins: [],
      peripherals: { TIM2: { enabled: false, params: { opMode: 'encoder' } } },
    })
    expect(renderEncoder(disabled, derivePeripheralUsage(disabled, data), data)).toBeNull()
    const v003 = getDeviceData('CH32V003F4P6')
    expect(renderEncoder(withEncoder(), derivePeripheralUsage(withEncoder(), v003), v003)).toBeNull()
  })

  it('缺 CH2 / 非法上拉 / 滤波越界 / 非法的描述不产出假 HAL', () => {
    const missing = withEncoder({
      pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} }],
    })
    expect(renderEncoder(missing, derivePeripheralUsage(missing, data), data)).toBeNull()
    const badParams: Record<string, string | number | boolean>[] = [
      { encoderPull: 'Bad' },
      { encoderFilter: 16 },
      { encoderFilter: -1 },
      { encoderFilter: 1.5 },
    ]
    for (const params of badParams) {
      const config = withEncoder({}, params)
      expect(renderEncoder(config, derivePeripheralUsage(config, data), data)).toBeNull()
    }
  })

  it('Embassy 时基占用 TIM2 → 不产出', () => {
    const config = withEncoder({ features: { embassy: true, debugPrint: false } })
    expect(renderEncoder(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })
})

describe('ENCODER_PLUGIN：插件契约', () => {
  it('enabled 恒真；render 贡献文件/模块/字段，无 IRQ 与 validate', () => {
    const ctx = contextOf(withEncoder())
    expect(ENCODER_PLUGIN.enabled(ctx)).toBe(true)
    const out = renderPeripheralPlugins([ENCODER_PLUGIN], ctx)
    expect(out.files.map((f) => f.path)).toEqual(['src/generated/encoder.rs'])
    expect(out.modules).toEqual(['encoder'])
    expect(out.fields).toEqual([
      { name: 'tim2', type: 'encoder::Tim2', call: 'encoder::init_tim2(p.TIM2, p.PA0, p.PA1)' },
    ])
    expect(out.irqs).toEqual([])
    expect(out.diagnostics).toEqual([])
    expect(collectPeripheralDiagnostics([ENCODER_PLUGIN], ctx)).toEqual([])
  })

  it('base 前缀透传到生成文件路径', () => {
    const ctx = { ...contextOf(withEncoder()), base: 'crates/v3f/' }
    const out = renderPeripheralPlugins([ENCODER_PLUGIN], ctx)
    expect(out.files[0].path).toBe('crates/v3f/src/generated/encoder.rs')
  })
})
