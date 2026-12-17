// M21.2 导出预检与生成共享诊断对齐：
// preflight 接收 selection，并与 generateProject 共用同一生效后端、解锁、缺引脚、
// clock、DMA、BLE 与插件诊断；保留定位目标与既有 warning，且关闭生成选择仍校验配置。
import { describe, expect, it } from 'vitest'
import { generateProject } from '@/model/codegen'
import { preflight } from '@/model/preflight'
import { getDeviceData } from '@/model/device'
import type { CodegenSelection, DeviceData, ProjectConfig } from '@/model/types'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

function baselineConfig(id: string): ProjectConfig {
  return EXPORT_BASELINE_CASES.find((item) => item.id === id)!.config
}

function minimalConfig(chip: string, over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip,
    projectName: 'preflight-align',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: '' },
    ...over,
  }
}

describe('preflight 与生成前共享诊断', () => {
  it('CH32 解锁口径一致：PA13 已解锁时预检与导出均不再报 SPECIAL_PIN_LOCKED', () => {
    const data = getDeviceData('CH32V203C8T6')
    const locked = minimalConfig('CH32V203C8T6', {
      pins: [{ pin: 'PA13', mode: 'INPUT', params: {} }],
    })
    const unlocked: ProjectConfig = { ...locked, unlockedPins: ['PA13'] }

    const lockedGen = generateProject(locked, data)
    const lockedReport = preflight(locked, data)
    expect(lockedGen.errors.map((e) => e.code)).toContain('SPECIAL_PIN_LOCKED')
    expect(lockedReport.errors).toContainEqual(
      expect.objectContaining({ code: 'SPECIAL_PIN_LOCKED', target: { view: 'pinout', pin: 'PA13' } }),
    )

    expect(generateProject(unlocked, data).errors.map((e) => e.code)).not.toContain('SPECIAL_PIN_LOCKED')
    expect(preflight(unlocked, data).errors.map((e) => e.code)).not.toContain('SPECIAL_PIN_LOCKED')
    expect(generateProject(unlocked, data).errors).toEqual([])
  })

  it('selection 生效：CH5xx vendorHal 守卫与导出同源并在 preflight 定位 Project settings', () => {
    const data = getDeviceData('CH582M')
    const config = minimalConfig('CH582M')
    const selection: Partial<CodegenSelection> = { vendorHal: false }

    const generated = generateProject(config, data, selection)
    const vendorError = generated.errors.find(
      (e) => e.code === 'TARGET_FEATURE_UNSUPPORTED' && e.message.includes('vendor'),
    )
    expect(vendorError).toBeDefined()

    const report = preflight(config, data, selection)
    expect(report.errors).toContainEqual(
      expect.objectContaining({
        code: vendorError!.code,
        level: 'error',
        message: vendorError!.message,
        target: { view: 'project-settings' },
      }),
    )
    expect(preflight(config, data).errors.some((e) => e.message.includes('vendor'))).toBe(false)
  })

  it('缺引脚插件诊断进入 preflight errors，且关闭生成选择仍校验；既有 warning 保留', () => {
    const data = getDeviceData('CH32V003F4P6')
    const config = minimalConfig('CH32V003F4P6', {
      peripherals: { USART1: { enabled: true, params: {} } },
    })
    const selection: Partial<CodegenSelection> = { usart: false, spi: false, i2c: false, adc: false }
    const generated = generateProject(config, data, selection)
    const missing = generated.errors.filter((e) => e.code === 'USART_TX_MISSING' || e.code === 'USART_RX_MISSING')
    expect(missing).toHaveLength(2)

    const report = preflight(config, data, selection)
    for (const error of missing) {
      expect(report.errors).toContainEqual(
        expect.objectContaining({
          code: error.code,
          level: 'error',
          message: error.message,
          target: expect.objectContaining({ view: 'peripherals', peripheral: 'USART1' }),
        }),
      )
    }
    // 原有冲突层 warning 不因合并生成期 error 而丢失
    expect(report.warnings).toContainEqual(
      expect.objectContaining({
        code: 'USART_TX_MISSING',
        level: 'warning',
        target: expect.objectContaining({ view: 'peripherals', peripheral: 'USART1' }),
      }),
    )
  })

  it('clock 输出选择错误随 selection 进入 preflight 并定位到外设', () => {
    const data = getDeviceData('CH32V203C8T6')
    const base = baselineConfig('ch32v203-embassy')
    const config: ProjectConfig = {
      ...base,
      features: { ...base.features, embassy: false },
      pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} }],
      peripherals: { TIM2: { enabled: true, params: { frequencyHz: 1000, dutyPercent: 25 } } },
    }
    const selection: Partial<CodegenSelection> = { clock: false }
    const generated = generateProject(config, data, selection)
    const clockSelectionError = generated.errors.find(
      (e) => e.code === 'TARGET_FEATURE_UNSUPPORTED' && e.message.includes('clock.rs'),
    )
    expect(clockSelectionError).toBeDefined()
    expect(preflight(config, data, selection).errors).toContainEqual(
      expect.objectContaining({
        code: clockSelectionError!.code,
        message: clockSelectionError!.message,
        target: expect.objectContaining({ view: 'peripherals', peripheral: 'TIM2' }),
      }),
    )
  })

  it('DMA 异步生成诊断进入 preflight；关闭外设选择仍校验', () => {
    const baseData = getDeviceData('CH32V203C8T6')
    const data: DeviceData = {
      ...baseData,
      dma: baseData.dma
        ? {
            ...baseData.dma,
            requests: baseData.dma.requests.filter((r) => !r.request.startsWith('USART1_')),
          }
        : undefined,
    }
    const config = baselineConfig('ch32v203-embassy')
    const selection: Partial<CodegenSelection> = { usart: false, spi: false, i2c: false, adc: false }
    const generated = generateProject(config, data, selection)
    const dmaErrors = generated.errors.filter(
      (e) => e.code === 'REMAP_UNDEFINED' && e.message.includes('DMA 请求'),
    )
    expect(dmaErrors.length).toBeGreaterThan(0)

    const report = preflight(config, data, selection)
    for (const error of dmaErrors) {
      expect(report.errors).toContainEqual(
        expect.objectContaining({
          code: error.code,
          level: 'error',
          message: error.message,
          target: expect.objectContaining({ view: 'peripherals', peripheral: 'USART1' }),
        }),
      )
    }
  })

  it('CH5xx BLE 插件诊断与后端特性 warning 进入 preflight', () => {
    const data = getDeviceData('CH582M')
    const base = baselineConfig('ch582m-ble')
    const config: ProjectConfig = {
      ...base,
      ble: { ...base.ble!, role: 'broadcaster' },
    }
    const generated = generateProject(config, data)
    const roleError = generated.errors.find((e) => e.code === 'BLE_ROLE_UNSUPPORTED')
    expect(roleError).toBeDefined()

    const report = preflight(config, data)
    expect(report.errors).toContainEqual(
      expect.objectContaining({ code: roleError!.code, level: 'error', message: roleError!.message }),
    )
    expect(report.warnings).toContainEqual(
      expect.objectContaining({
        code: 'TARGET_FEATURE_UNSUPPORTED',
        message: expect.stringContaining('debugPrint'),
      }),
    )
  })

  it('畸形配置先做结构检查：生成与预检立即阻断且不执行后续推导', () => {
    const data = getDeviceData('CH32V003F4P6')
    const malformed = {
      version: 1,
      chip: 'CH32V003F4P6',
      projectName: 'bad-shape',
      pins: [null],
      naming: { prefix: '' },
      features: { embassy: false, debugPrint: false },
      hal: { rev: '' },
    } as unknown as ProjectConfig

    let generated: ReturnType<typeof generateProject> | null = null
    expect(() => {
      generated = generateProject(malformed, data)
    }).not.toThrow()
    expect(generated!.files).toEqual([])
    expect(generated!.errors).toHaveLength(1)
    expect(generated!.errors[0]).toMatchObject({
      code: 'PROJECT_CONFIG_INVALID',
      level: 'error',
      message: expect.stringContaining('pins[0]'),
    })

    const report = preflight(malformed, data)
    expect(report.errors).toHaveLength(1)
    expect(report.errors[0]).toMatchObject({
      code: 'PROJECT_CONFIG_INVALID',
      level: 'error',
      message: expect.stringContaining('pins[0]'),
    })
    expect(report.warnings).toEqual([])
  })

  it('BLE 同名错误码只报一次（BLE_NAME_TOO_LONG）', () => {
    const data = getDeviceData('CH582M')
    const base = baselineConfig('ch582m-ble')
    const config: ProjectConfig = {
      ...base,
      ble: { ...base.ble!, deviceName: 'X'.repeat(60) },
    }
    const generated = generateProject(config, data)
    expect(generated.errors.filter((e) => e.code === 'BLE_NAME_TOO_LONG')).toHaveLength(1)
    const report = preflight(config, data)
    expect(report.errors.filter((e) => e.code === 'BLE_NAME_TOO_LONG')).toHaveLength(1)
  })

  it('时钟节点定位与 warning 保留：非法时钟仍按节点定位且不重复冲突层错误', () => {
    const data = getDeviceData('CH32V003F4P6')
    const clock = { source: 'PLL', pllSource: 'HSI', pll: { mul: 3 }, ahb: 1, apb1: 1, apb2: 1 }
    const config = minimalConfig('CH32V003F4P6', { clock })
    const report = preflight(config, data)
    const clockErrors = report.errors.filter((e) => e.code === 'PERIPHERAL_CLOCK_INVALID' && !e.target.peripheral)
    expect(clockErrors.length).toBeGreaterThan(0)
    expect(clockErrors.every((e) => e.target.view === 'clock' && !!e.target.node)).toBe(true)
    expect(report.warnings).toContainEqual(
      expect.objectContaining({ code: 'CLOCK_WARNING', target: expect.objectContaining({ view: 'clock', node: 'ADC' }) }),
    )
  })
})
