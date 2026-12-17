// M21.2 remap 领域解析回归：隐式/显式启用、引脚锁定、实例选择、SPI/I2C/USART/PWM、H417 独立 AF。
// 验收：空交集或锁定不兼容在预检/读数/生成前给出可定位错误；启用且导出的实例不静默漏文件。
import { describe, expect, it } from 'vitest'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { checkConflicts } from '@/model/conflicts'
import { preflight } from '@/model/preflight'
import { generateProject } from '@/model/codegen'
import { derivePeripheralUsage } from '@/model/peripherals'
import { pwmReadouts } from '@/model/peripherals/pwm'
import { HAL_REV } from '@/model/codegen/halRev'
import type { DeviceData, PinAssignment, ProjectConfig } from '@/model/types'

const v203 = getDeviceData('CH32V203C8T6')
const v003 = getDeviceData('CH32V003F4P6')
const h417 = getDeviceData('CH32H417QEU6')

function configOf(data: DeviceData, overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  const preset = data.clock.presets.find((p) => p.id === '144MHZ_HSI') ?? data.clock.presets[0]
  const clock = presetToConfig(data.clock, preset, defaultClock(data.clock))
  return {
    version: 1,
    chip: data.chip.chip,
    projectName: 'remap-resolution-test',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    clock,
    ...overrides,
  }
}

function af(pin: string, signal: string, remap?: number): PinAssignment {
  return { pin, mode: 'AF', function: signal, remap, params: {} }
}

function conflictOf(config: ProjectConfig, data: DeviceData, peripheral: string, code = 'REMAP_MISMATCH') {
  return checkConflicts(config, data, []).find((c) => c.code === code && c.peripheral === peripheral)
}

describe('PWM 锁定 remap 与隐式启用', () => {
  const lockedPwm = configOf(v203, {
    pins: [af('PA0', 'TIM2_CH1', 2)],
  })

  it('仅 AF 引脚锁定 remap=2（描述仅支持 0）：预检报 TIM2 可定位错误', () => {
    const c = conflictOf(lockedPwm, v203, 'TIM2')
    expect(c).toMatchObject({ level: 'error', code: 'REMAP_MISMATCH', peripheral: 'TIM2', pins: ['PA0'] })
    const report = preflight(lockedPwm, v203)
    expect(report.errors).toContainEqual(expect.objectContaining({
      code: 'REMAP_MISMATCH',
      target: expect.objectContaining({ view: 'peripherals', peripheral: 'TIM2', pin: 'PA0' }),
    }))
  })

  it('锁定不兼容时生成报错而不是静默缺 pwm.rs；读数不编造频率', () => {
    const result = generateProject(lockedPwm, v203)
    expect(result.files).toEqual([])
    expect(result.errors).toContainEqual(expect.objectContaining({
      code: 'REMAP_MISMATCH',
      level: 'error',
      peripheral: 'TIM2',
    }))
    expect(pwmReadouts(lockedPwm, v203, 'TIM2')).toEqual([
      { label: '时钟域', value: 'APB1_TIMER' },
      { label: '计数时钟', value: '144 MHz' },
    ])
  })

  it('锁定 remap=0 的合法配置仍产出 pwm.rs', () => {
    const ok = configOf(v203, {
      pins: [af('PA0', 'TIM2_CH1', 0)],
      peripherals: { TIM2: { enabled: true, params: {} } },
    })
    const result = generateProject(ok, v203)
    expect(result.errors).toEqual([])
    expect(result.files.some((f) => f.path === 'src/generated/pwm.rs')).toBe(true)
  })

  it('仅 AF 引脚隐式启用 TIM2（无 peripherals 状态）同样产出 pwm.rs', () => {
    const ok = configOf(v203, { pins: [af('PA0', 'TIM2_CH1', 0)] })
    const result = generateProject(ok, v203)
    expect(result.errors).toEqual([])
    expect(result.files.some((f) => f.path === 'src/generated/pwm.rs')).toBe(true)
  })
})

describe('分组模型空交集（隐式 AF 与显式启用同源）', () => {
  const usartPins = [
    af('PA9', 'USART1_TX', 0),
    af('PB7', 'USART1_RX', 1),
  ]

  it.each([
    ['隐式 AF', configOf(v203, { pins: usartPins })],
    ['显式启用', configOf(v203, { pins: usartPins, peripherals: { USART1: { enabled: true, params: {} } } })],
  ])('V203 USART1 %s：TX remap0 + RX remap1 报无交集并可定位', (_name, config) => {
    const c = conflictOf(config, v203, 'USART1')
    expect(c).toMatchObject({ code: 'REMAP_MISMATCH', level: 'error', peripheral: 'USART1' })
    expect(c!.message).toContain('无交集')
    expect(c!.pins).toEqual(expect.arrayContaining(['PA9', 'PB7']))
    const result = generateProject(config, v203)
    expect(result.files).toEqual([])
    expect(result.errors.some((e) => e.code === 'REMAP_MISMATCH' && e.peripheral === 'USART1')).toBe(true)
  })

  it('V203 SPI1：SCK/MISO remap0 + MOSI remap1（显式启用）被拦截', () => {
    const config = configOf(v203, {
      pins: [
        af('PA5', 'SPI1_SCK', 0),
        af('PA6', 'SPI1_MISO', 0),
        af('PB5', 'SPI1_MOSI', 1),
      ],
      peripherals: { SPI1: { enabled: true, params: {} } },
    })
    const c = conflictOf(config, v203, 'SPI1')
    expect(c).toMatchObject({ code: 'REMAP_MISMATCH', level: 'error', peripheral: 'SPI1' })
    expect(c!.pins).toEqual(expect.arrayContaining(['PA5', 'PA6', 'PB5']))
    const result = generateProject(config, v203)
    expect(result.files).toEqual([])
    expect(result.errors.some((e) => e.code === 'REMAP_MISMATCH' && e.peripheral === 'SPI1')).toBe(true)
  })

  it('V203 I2C1：SCL remap0 + SDA remap1（隐式 AF）被拦截', () => {
    const config = configOf(v203, {
      pins: [
        af('PB6', 'I2C1_SCL', 0),
        af('PB9', 'I2C1_SDA', 1),
      ],
    })
    const c = conflictOf(config, v203, 'I2C1')
    expect(c).toMatchObject({ code: 'REMAP_MISMATCH', level: 'error', peripheral: 'I2C1' })
    expect(c!.pins).toEqual(expect.arrayContaining(['PB6', 'PB9']))
    const result = generateProject(config, v203)
    expect(result.files).toEqual([])
    expect(result.errors.some((e) => e.code === 'REMAP_MISMATCH' && e.peripheral === 'I2C1')).toBe(true)
  })

  it('实例选择与引脚组合不兼容：显式 remap=1 配 remap0 引脚 → 拦截', () => {
    const config = configOf(v203, {
      pins: [
        af('PA9', 'USART1_TX', 0),
        af('PA10', 'USART1_RX', 0),
      ],
      peripherals: { USART1: { enabled: true, params: {}, remap: 1 } },
    })
    expect(conflictOf(config, v203, 'USART1')).toMatchObject({ code: 'REMAP_MISMATCH', peripheral: 'USART1' })
    const result = generateProject(config, v203)
    expect(result.files).toEqual([])
    expect(result.errors.some((e) => e.code === 'REMAP_MISMATCH' && e.peripheral === 'USART1')).toBe(true)
  })
})

describe('引脚锁定参与档位选择', () => {
  it('V003 SPI1 多档引脚锁定 remap=1：推导与生成使用 1 而非无视锁定取最小档', () => {
    const config = configOf(v003, {
      pins: [
        af('PC5', 'SPI1_SCK'),
        af('PC6', 'SPI1_MOSI'),
        af('PC7', 'SPI1_MISO', 1),
      ],
    })
    const u = derivePeripheralUsage(config, v003).find((x) => x.id === 'SPI1')!
    expect(u.enabled).toBe(true)
    expect(u.remap).toBe(1)
    const result = generateProject(config, v003)
    expect(result.errors).toEqual([])
    const spi = result.files.find((f) => f.path === 'src/generated/spi.rs')!.content
    expect(spi).toContain('::<1>')
  })

  it('V003 SPI1 多档引脚锁定不一致 → REMAP_MISMATCH', () => {
    const config = configOf(v003, {
      pins: [
        af('PC5', 'SPI1_SCK', 0),
        af('PC6', 'SPI1_MOSI', 1),
        af('PC7', 'SPI1_MISO'),
      ],
    })
    expect(conflictOf(config, v003, 'SPI1')).toMatchObject({ code: 'REMAP_MISMATCH', peripheral: 'SPI1' })
    expect(generateProject(config, v003).errors.some((e) => e.code === 'REMAP_MISMATCH')).toBe(true)
  })
})

describe('H417 每引脚独立 AF 保持独立', () => {
  it('USART1 TX(AF7) + RX(AF4) 不同 AF 合法：无 REMAP_MISMATCH 且正常生成', () => {
    const config = configOf(h417, {
      pins: [
        // 预选行的 TX 已作 GPIO，实际 TX 在 PB6，不应误报重复占用。
        { pin: 'PB14', mode: 'OUTPUT', params: {} },
        af('PB6', 'USART1_TX', 7),
        af('PB15', 'USART1_RX', 4),
      ],
      peripherals: { USART1: { enabled: true, params: {} } },
    })
    expect(checkConflicts(config, h417, []).some((c) => c.code === 'REMAP_MISMATCH')).toBe(false)
    expect(preflight(config, h417).errors).toEqual([])
    const result = generateProject(config, h417)
    expect(result.errors).toEqual([])
    const usart = result.files.find((f) => f.path === 'v3f/src/generated/usart.rs')!.content
    expect(usart).toContain('TX=PB6(AF7) RX=PB15(AF4)')
  })
})
