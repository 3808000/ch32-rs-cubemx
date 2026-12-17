// M21.3 TIM 更新中断生成：锁定 HAL a0863eb 的 low_level Timer + Bctm UIF 清理写法。
// 覆盖插件契约、单/多实例计数与 ISR、初始化时序、非法配置不出假 HAL、base 前缀。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { renderTimerUpdate, TIMER_UPDATE_PLUGIN } from '@/model/codegen/timer'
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
    projectName: 'timer-update-codegen-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
  }
}

const base = presetConfig('144MHZ_HSI')

function withUpdate(
  overrides: Partial<ProjectConfig> = {},
  params: Record<string, string | number | boolean> = {},
): ProjectConfig {
  return {
    ...base,
    pins: [],
    peripherals: { TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 1000, ...params } } },
    interrupts: [{ irq: 'TIM2', enabled: true, priority: 4 }],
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

describe('renderTimerUpdate：TIM2 周期更新中断', () => {
  it('输出 timer.rs、Generated.tim2 字段与 mod.rs bind_interrupts 绑定', () => {
    const config = withUpdate()
    const mod = renderTimerUpdate(config, derivePeripheralUsage(config, data), data)!
    expect(mod.file.path).toBe('src/generated/timer.rs')
    expect(mod.module).toBe('timer')
    expect(mod.fields).toEqual([
      { name: 'tim2', type: 'timer::Tim2', call: 'timer::init_tim2(p.TIM2)' },
    ])
    expect(mod.irqs).toEqual([{ irq: 'TIM2', handler: 'timer::Tim2UpdateHandler' }])
  })

  it('ISR 严格按 Bctm 清 UIF，使用 AtomicU32 load/store + wrapping_add 计数', () => {
    const config = withUpdate()
    const src = renderTimerUpdate(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('use core::sync::atomic::{AtomicU32, Ordering};')
    expect(src).toContain('static TIM2_UPDATES: AtomicU32 = AtomicU32::new(0);')
    expect(src).toContain('pub struct Tim2UpdateHandler;')
    expect(src).toContain(
      'impl hal::interrupt::typelevel::Handler<hal::interrupt::typelevel::TIM2> for Tim2UpdateHandler',
    )
    expect(src).toContain(
      'hal::pac::timer::Bctm::from_ptr(<hal::peripherals::TIM2 as hal::timer::CoreInstance>::regs())',
    )
    expect(src).toContain('if regs.intfr().read().uif() {')
    expect(src).toContain('regs.intfr().write_value(hal::pac::timer::regs::Intfr(0xfffe));')
    expect(src).toContain('TIM2_UPDATES.load(Ordering::Relaxed).wrapping_add(1)')
    expect(src).toContain('TIM2_UPDATES.store(next, Ordering::Relaxed);')
    // ISR 不执行用户回调
    expect(src).not.toContain('callback')
  })

  it('初始化顺序：设频 → 清 UIF → 清计数 → unpend → 使能 UIE → start，不提前开向量', () => {
    const config = withUpdate()
    const src = renderTimerUpdate(config, derivePeripheralUsage(config, data), data)!.file.content
    const init = src.slice(src.indexOf('pub fn init_tim2'))
    expect(init).toContain("pub fn init_tim2(peri: hal::Peri<'static, hal::peripherals::TIM2>) -> Tim2")
    expect(init).toContain('let timer = hal::timer::low_level::Timer::new(peri);')
    expect(init).toContain('timer.set_frequency(hal::time::Hertz(1_000));')
    expect(init).toContain('timer.clear_update_interrupt();')
    expect(init).toContain('TIM2_UPDATES.store(0, Ordering::Relaxed);')
    expect(init).toContain('hal::interrupt::typelevel::TIM2::unpend();')
    expect(init).toContain('timer.enable_update_interrupt(true);')
    expect(init).toContain('timer.start();')
    const sequence = [
      'Timer::new(peri)',
      'set_frequency',
      'clear_update_interrupt',
      'TIM2_UPDATES.store(0',
      'typelevel::TIM2::unpend',
      'enable_update_interrupt(true)',
      'timer.start()',
    ]
    for (let i = 1; i < sequence.length; i++) {
      expect(init.indexOf(sequence[i - 1])).toBeLessThan(init.indexOf(sequence[i]))
    }
    // 向量使能由 irq.rs / NVIC 配置负责
    expect(src).not.toContain('TIM2::enable()')
    expect(src).not.toContain('UpdateInterrupt::enable')
  })

  it('Timer 保存在 Generated.tim2 包装中，单次创建且提供只读 update_count 方法', () => {
    const config = withUpdate()
    const src = renderTimerUpdate(config, derivePeripheralUsage(config, data), data)!.file.content
    expect(src).toContain('pub struct Tim2 {')
    expect(src).toContain("    timer: hal::timer::low_level::Timer<'static, hal::peripherals::TIM2>,")
    expect(src).toContain('pub fn update_count(&self) -> u32 {')
    expect(src).toContain('TIM2_UPDATES.load(Ordering::Relaxed)')
    expect(src).toContain('pub fn timer(&self)')
    expect(src.match(/Timer::new\(/g)).toHaveLength(1)
    expect(src).not.toContain('steal')
  })

  it('确定性：同一配置两次渲染逐字节一致', () => {
    const config = withUpdate()
    const usages = derivePeripheralUsage(config, data)
    expect(renderTimerUpdate(config, usages, data)!.file.content).toBe(
      renderTimerUpdate(config, usages, data)!.file.content,
    )
  })
})

describe('renderTimerUpdate：模式与真值门禁', () => {
  it('缺省 opMode / PWM / 未启用 / 非 timer 器件不产出 timer.rs', () => {
    const pwm = withUpdate({
      peripherals: { TIM2: { enabled: true, params: { frequencyHz: 1000, dutyPercent: 25 } } },
    })
    expect(renderTimerUpdate(pwm, derivePeripheralUsage(pwm, data), data)).toBeNull()
    const disabled = withUpdate({ peripherals: { TIM2: { enabled: false, params: { opMode: 'update' } } } })
    expect(renderTimerUpdate(disabled, derivePeripheralUsage(disabled, data), data)).toBeNull()
    const v003 = getDeviceData('CH32V003F4P6')
    expect(renderTimerUpdate(withUpdate(), derivePeripheralUsage(withUpdate(), v003), v003)).toBeNull()
  })

  it.each([
    ['非法频率 0', { frequencyHz: 0 }],
    ['非整数频率', { frequencyHz: 1000.5 }],
    ['频率高于计数时钟', { frequencyHz: 200_000_000 }],
  ])('%s → null（不输出假 HAL）', (_name, params) => {
    const config = withUpdate({}, params)
    expect(renderTimerUpdate(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })

  it('update 模式与 TIM2 AF 引脚冲突 → null', () => {
    const config = withUpdate({
      pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} }],
    })
    expect(renderTimerUpdate(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })

  it('直接调用插件时也要求启用中断', () => {
    const config = withUpdate({ interrupts: [] })
    expect(renderTimerUpdate(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })

  it('Embassy 时基占用 TIM2 → null', () => {
    const config = withUpdate({ features: { embassy: true, debugPrint: false } })
    expect(renderTimerUpdate(config, derivePeripheralUsage(config, data), data)).toBeNull()
  })
})

describe('TIMER_UPDATE_PLUGIN：插件契约与多实例', () => {
  it('enabled 恒真；render 贡献文件/模块/字段/irqs；无阻断 validate', () => {
    const ctx = contextOf(withUpdate())
    expect(TIMER_UPDATE_PLUGIN.enabled(ctx)).toBe(true)
    const out = renderPeripheralPlugins([TIMER_UPDATE_PLUGIN], ctx)
    expect(out.files.map((f) => f.path)).toEqual(['src/generated/timer.rs'])
    expect(out.modules).toEqual(['timer'])
    expect(out.fields).toEqual([
      { name: 'tim2', type: 'timer::Tim2', call: 'timer::init_tim2(p.TIM2)' },
    ])
    expect(out.irqs).toEqual([{ irq: 'TIM2', handler: 'timer::Tim2UpdateHandler' }])
    expect(out.diagnostics).toEqual([])
    expect(collectPeripheralDiagnostics([TIMER_UPDATE_PLUGIN], ctx)).toEqual([])
  })

  it('base 前缀（双核 workspace 路径）透传到文件路径', () => {
    const ctx = { ...contextOf(withUpdate()), base: 'crates/v3f/' }
    const out = renderPeripheralPlugins([TIMER_UPDATE_PLUGIN], ctx)
    expect(out.files[0].path).toBe('crates/v3f/src/generated/timer.rs')
  })

  it('多实例：每个定时器独立计数静态量与 handler', () => {
    const tim3: OnChipPeripheralInstance = {
      ...data.peripherals.onChip!.find(i => i.id === 'TIM2')!,
      id: 'TIM3',
      updateIrq: 'TIM3',
      remaps: [{ remap: 0, roles: { ch1: 'PA6' } }],
    }
    const device: DeviceData = {
      ...data,
      peripherals: {
        ...data.peripherals,
        onChip: [...(data.peripherals.onChip ?? []), tim3],
      },
    }
    const config = withUpdate({
      peripherals: {
        TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 1000 } },
        TIM3: { enabled: true, params: { opMode: 'update', frequencyHz: 500 } },
      },
      interrupts: [
        { irq: 'TIM2', enabled: true, priority: 4 },
        { irq: 'TIM3', enabled: true, priority: 5 },
      ],
    })
    const mod = renderTimerUpdate(config, derivePeripheralUsage(config, device), device)!
    expect(mod.file.content).toContain('static TIM2_UPDATES: AtomicU32 = AtomicU32::new(0);')
    expect(mod.file.content).toContain('static TIM3_UPDATES: AtomicU32 = AtomicU32::new(0);')
    expect(mod.file.content).toContain('pub struct Tim2UpdateHandler;')
    expect(mod.file.content).toContain('pub struct Tim3UpdateHandler;')
    expect(mod.file.content).toContain('timer.set_frequency(hal::time::Hertz(500));')
    expect(mod.irqs).toEqual([
      { irq: 'TIM2', handler: 'timer::Tim2UpdateHandler' },
      { irq: 'TIM3', handler: 'timer::Tim3UpdateHandler' },
    ])
  })
})
