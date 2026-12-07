import { describe, expect, it } from 'vitest'
import { buildManifest, classifyFileGroup, generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { DEFAULT_BLE_CONFIG } from '@/model/types'
import type { CodegenSelection, ProjectConfig } from '@/model/types'
import { buildExportPlan } from '@/services/exportPlan'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

const omitPeripherals: Partial<CodegenSelection> = { usart: false, spi: false, i2c: false, adc: false }
const enabled = { enabled: true, params: {} }

function invalidConfig(chip: string, overrides: Partial<ProjectConfig>): ProjectConfig {
  return {
    version: 1,
    chip,
    projectName: 'diagnostics',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: '' },
    ...overrides,
  }
}

describe('外设生成插件', () => {
  it('CH32 保持缺引脚和时钟诊断的顺序，关闭生成项仍校验配置', () => {
    const config = invalidConfig('CH32V003F4P6', {
      clock: { source: 'LSI', ahb: 1, apb1: 1, apb2: 1 },
      pins: [{ pin: 'PC5', mode: 'AF', function: 'SPI1_SCK', remap: 0, params: {} }],
      peripherals: { USART1: enabled, SPI1: enabled, I2C1: enabled },
    })
    const data = getDeviceData(config.chip)
    const result = generateProject(config, data, omitPeripherals)
    expect(result).toEqual(generateProject(config, data))
    expect(result.files).toEqual([])
    expect(result.errors.map(({ code, peripheral }) => [code, peripheral])).toEqual([
      ['PERIPHERAL_CLOCK_INVALID', undefined],
      ['USART_TX_MISSING', 'USART1'],
      ['USART_RX_MISSING', 'USART1'],
      ['REMAP_UNDEFINED', 'SPI1'],
      ['REMAP_UNDEFINED', 'SPI1'],
      ['REMAP_UNDEFINED', 'I2C1'],
      ['REMAP_UNDEFINED', 'I2C1'],
      ['PERIPHERAL_CLOCK_INVALID', 'USART1'],
      ['CLOCK_DISPLAY_ONLY_SOURCE', undefined],
    ])
  })

  it('CH5xx 保持后端守卫、外设诊断及 HAL 时钟诊断的顺序', () => {
    const config = invalidConfig('CH582M', {
      clock: { source: 'CK32K', ahb: 1, apb1: 1, apb2: 1 },
      pins: [{ pin: 'PA1', mode: 'OUTPUT', params: { outputType: 'OPEN_DRAIN' } }],
      peripherals: { UART0: enabled, SPI0: enabled },
    })
    const data = getDeviceData(config.chip)
    const result = generateProject(config, data, { vendorHal: false, ...omitPeripherals })
    expect(result).toEqual(generateProject(config, data, { vendorHal: false }))
    expect(result.files).toEqual([])
    expect(result.errors.map(({ code, peripheral }) => [code, peripheral])).toEqual([
      ['PERIPHERAL_CLOCK_INVALID', undefined],
      ['TARGET_FEATURE_UNSUPPORTED', undefined],
      ['TARGET_FEATURE_UNSUPPORTED', undefined],
      ['USART_TX_MISSING', 'UART0'],
      ['USART_RX_MISSING', 'UART0'],
      ['REMAP_UNDEFINED', 'SPI0'],
      ['SPI_HALFDUPLEX_UNSUPPORTED', 'SPI0'],
      ['BAUDRATE_UNREPRESENTABLE', 'UART0'],
      ['SPI_FREQUENCY_UNREPRESENTABLE', 'SPI0'],
      ['CLOCK_PRESET_UNAVAILABLE', undefined],
    ])
    expect(result.errors[1].message).toContain('vendor')
    expect(result.errors[2].message).toContain('OPEN_DRAIN')
  })

  it('CH582M 混合导出保持 BLE 所需时钟、文件顺序和控制台资源', () => {
    const fixture = EXPORT_BASELINE_CASES.find(({ id }) => id === 'ch582m-ble')!
    const config: ProjectConfig = {
      ...fixture.config,
      pins: [
        ...fixture.config.pins,
        { pin: 'PB7', mode: 'AF', function: 'UART0_TX', remap: 0, params: {} },
        { pin: 'PB4', mode: 'AF', function: 'UART0_RX', remap: 0, params: {} },
        { pin: 'PA4', mode: 'ANALOG', function: 'ADC_IN0', params: {} },
      ],
    }
    const { files, errors } = generateProject(config, getDeviceData(config.chip), { clock: false, pins: false })
    expect(errors).toEqual([])
    const generated = files.filter(({ path }) => path.startsWith('src/generated/'))
    expect(generated.map(({ path }) => path.slice('src/generated/'.length))).toEqual([
      'clock.rs', 'usart.rs', 'adc.rs', 'ble.rs', 'board.rs', 'diag.rs', 'entropy.rs', 'mod.rs',
    ])
    const aggregate = generated.find(({ path }) => path === 'src/generated/mod.rs')!.content
    expect(aggregate.match(/^pub mod \w+;/gm)).toEqual([
      'pub mod clock;', 'pub mod usart;', 'pub mod adc;', 'pub mod board;',
      'pub mod diag;', 'pub mod ble;', 'pub mod entropy;',
    ])
    expect(aggregate).toContain('board::console(p.UART1, p.PA9)')
  })

  it('CH582M 关闭 BLE 时可以导出含有保留 BLE 配置的工程', () => {
    const fixture = EXPORT_BASELINE_CASES.find(({ id }) => id === 'ch582m-ble')!
    const config: ProjectConfig = {
      ...fixture.config,
      features: { ...fixture.config.features, ble: false },
      ble: { ...DEFAULT_BLE_CONFIG, role: 'observer' },
    }
    const { files, errors } = generateProject(config, getDeviceData(config.chip))
    expect(errors).toEqual([])
    expect(files.map(({ path }) => path)).not.toContain('src/generated/ble.rs')
  })

  it('再次导出移除取消选择的外设模块，保留用户修改的入口', async () => {
    const fixture = EXPORT_BASELINE_CASES.find(({ id }) => id === 'ch32v203-embassy')!
    const data = getDeviceData(fixture.chip)
    const first = generateProject(fixture.config, data, { readme: false })
    const second = generateProject(fixture.config, data, { readme: false, usart: false })
    expect(first.errors).toEqual([])
    expect(second.errors).toEqual([])

    const manifest = await buildManifest(first.files.map(({ path, content }) => ({
      path, group: classifyFileGroup(path), data: content,
    })), fixture.config, { name: 'cubemx', version: '0.1.0' })
    const disk = Object.fromEntries(first.files.map(({ path, content }) => [path, content]))
    disk['src/main.rs'] += '\n// 用户修改\n'
    const plan = await buildExportPlan(second.files.map(({ path, content }) => ({
      path, group: classifyFileGroup(path), data: content,
    })), manifest, disk)

    expect(plan.filter(({ action }) => action !== 'unchanged')).toEqual([
      { path: 'src/generated/mod.rs', group: 'generated', action: 'update' },
      { path: 'src/main.rs', group: 'user_code', action: 'conflict', resolution: 'skip' },
      { path: 'src/generated/usart.rs', group: 'generated', action: 'delete' },
    ])
  })
})
