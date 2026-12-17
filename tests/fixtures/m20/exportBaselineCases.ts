// M20.0 导出基线用例：七颗芯片各一个代表配置。
// 时钟走各芯片的数据预设（不手抄频率），引脚/外设显式写死——数据或模板变化时基线会失败，
// 由复核者确认是「预期变更」还是「回归」。新增用例须同时更新 docs/M20_EXPORT_BASELINE.md。
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import type { PinAssignment, PinMode, ProjectConfig } from '@/model/types'
import { DEFAULT_BLE_CONFIG } from '@/model/types'
import { HAL_REV } from '@/model/codegen/halRev'

/** 基线用例：id 同时是基线 JSON 的键，改动等于重建基线。 */
export interface ExportBaselineCase {
  id: string
  chip: string
  /** 运行时档位（blocking / embassy），B 双核与 BLE 见 note。 */
  runtime: 'blocking' | 'embassy'
  /** 该用例覆盖的能力点，写入测试名便于定位。 */
  note: string
  config: ProjectConfig
}

function pin(pinName: string, mode: PinMode, overrides: Partial<PinAssignment> = {}): PinAssignment {
  return { pin: pinName, mode, params: {}, ...overrides }
}

/** 数据预设 → 时钟配置（预设 id 缺失直接抛错，避免静默换档）。 */
function presetClock(chip: string, presetId: string): ProjectConfig['clock'] {
  const data = getDeviceData(chip)
  const preset = data.clock.presets.find((p) => p.id === presetId)
  if (!preset) {
    throw new Error(`${chip} 缺少时钟预设 ${presetId}（基线用例需随数据更新）`)
  }
  return presetToConfig(data.clock, preset, defaultClock(data.clock))
}

function baselineConfig(
  chip: string,
  overrides: Partial<ProjectConfig> & Pick<ProjectConfig, 'projectName'>,
  presetId: string,
): ProjectConfig {
  return {
    ...overrides,
    version: 1,
    chip,
    pins: overrides.pins ?? [],
    naming: overrides.naming ?? { prefix: '' },
    features: overrides.features ?? { embassy: false, debugPrint: false },
    hal: overrides.hal ?? { rev: HAL_REV },
    clock: presetClock(chip, presetId),
  }
}

const ledPin = (p: string, level: 'LOW' | 'HIGH' = 'LOW'): PinAssignment =>
  pin(p, 'OUTPUT', { label: 'LED_RUN', params: { outputType: 'PUSH_PULL', speed: 'MEDIUM', level } })

const buttonPin = (p: string): PinAssignment =>
  pin(p, 'INPUT', { label: 'BUTTON', params: { pull: 'UP', exti: { enabled: true, edge: 'FALLING' } } })

const usartPins = (tx: string, rx: string, id: string, remap: number): PinAssignment[] => [
  pin(tx, 'AF', { function: `${id}_TX`, remap }),
  pin(rx, 'AF', { function: `${id}_RX`, remap }),
]

const spiPins = (sck: string, mosi: string, miso: string, id: string, remap = 0): PinAssignment[] => [
  pin(sck, 'AF', { function: `${id}_SCK`, remap }),
  pin(mosi, 'AF', { function: `${id}_MOSI`, remap }),
  pin(miso, 'AF', { function: `${id}_MISO`, remap }),
]

const i2cPins = (scl: string, sda: string, id: string, remap = 0): PinAssignment[] => [
  pin(scl, 'AF', { function: `${id}_SCL`, remap }),
  pin(sda, 'AF', { function: `${id}_SDA`, remap }),
]

const adcPin = (p: string, channel: string): PinAssignment => pin(p, 'ANALOG', { function: channel })

export const EXPORT_BASELINE_CASES: ExportBaselineCase[] = [
  {
    id: 'ch32v003-blocking',
    chip: 'CH32V003F4P6',
    runtime: 'blocking',
    note: '48MHz HSI · GPIO/EXTI/USART1 remap0/ADC（rv32ec tier-3）',
    config: baselineConfig(
      'CH32V003F4P6',
      {
        projectName: 'm20-v003',
        features: { embassy: false, debugPrint: true },
        pins: [
          ledPin('PD4', 'HIGH'),
          buttonPin('PD3'),
          ...usartPins('PD5', 'PD6', 'USART1', 0),
          adcPin('PD2', 'ADC_IN3'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          ADC1: { enabled: true, params: {} },
        },
      },
      '48MHZ_HSI',
    ),
  },
  {
    id: 'ch32v103-blocking',
    chip: 'CH32V103C8T6',
    runtime: 'blocking',
    note: '72MHz HSI（APB÷2）· USART1/SPI1/I2C1/ADC + GPIO/EXTI',
    config: baselineConfig(
      'CH32V103C8T6',
      {
        projectName: 'm20-v103',
        features: { embassy: false, debugPrint: true },
        pins: [
          ledPin('PB12'),
          buttonPin('PC13'),
          ...usartPins('PA9', 'PA10', 'USART1', 0),
          ...spiPins('PA5', 'PA7', 'PA6', 'SPI1'),
          ...i2cPins('PB6', 'PB7', 'I2C1'),
          adcPin('PA0', 'ADC_IN0'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          SPI1: { enabled: true, params: {} },
          I2C1: { enabled: true, params: {} },
          ADC1: { enabled: true, params: {} },
        },
      },
      '72MHZ_HSI',
    ),
  },
  {
    id: 'ch32v203-embassy',
    chip: 'CH32V203C8T6',
    runtime: 'embassy',
    note: '144MHz HSI · embassy 异步 USART1/SPI1/I2C1/ADC + DMA',
    config: baselineConfig(
      'CH32V203C8T6',
      {
        projectName: 'm20-v203-async',
        features: { embassy: true, debugPrint: true },
        pins: [
          ledPin('PB0'),
          buttonPin('PB1'),
          ...usartPins('PA9', 'PA10', 'USART1', 0),
          ...spiPins('PA5', 'PA7', 'PA6', 'SPI1'),
          ...i2cPins('PB6', 'PB7', 'I2C1'),
          adcPin('PA0', 'ADC_IN0'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          SPI1: { enabled: true, params: {} },
          I2C1: { enabled: true, params: {} },
          ADC1: { enabled: true, params: {} },
        },
      },
      '144MHZ_HSI',
    ),
  },
  {
    id: 'ch32v307-blocking',
    chip: 'CH32V307VCT6',
    runtime: 'blocking',
    note: '144MHz HSI · 自定义 imfc target（nightly/build-std）· USART/SPI/I2C/ADC',
    config: baselineConfig(
      'CH32V307VCT6',
      {
        projectName: 'm20-v307',
        features: { embassy: false, debugPrint: true },
        pins: [
          ledPin('PC13'),
          buttonPin('PB1'),
          ...usartPins('PA9', 'PA10', 'USART1', 0),
          ...spiPins('PA5', 'PA7', 'PA6', 'SPI1'),
          ...i2cPins('PB6', 'PB7', 'I2C1'),
          adcPin('PA0', 'ADC_IN0'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          SPI1: { enabled: true, params: {} },
          I2C1: { enabled: true, params: {} },
          ADC1: { enabled: true, params: {} },
        },
      },
      '144MHZ_HSI',
    ),
  },
  {
    id: 'ch32x035-blocking',
    chip: 'CH32X035C8T6',
    runtime: 'blocking',
    note: '48MHz HSI（无 PLL）· USART1/SPI1/I2C1/ADC + GPIO/EXTI',
    config: baselineConfig(
      'CH32X035C8T6',
      {
        projectName: 'm20-x035',
        features: { embassy: false, debugPrint: true },
        pins: [
          ledPin('PB0'),
          buttonPin('PA2'),
          ...usartPins('PB10', 'PB11', 'USART1', 0),
          ...spiPins('PA5', 'PA7', 'PA6', 'SPI1'),
          ...i2cPins('PA10', 'PA11', 'I2C1'),
          adcPin('PA1', 'ADC_IN1'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          SPI1: { enabled: true, params: {} },
          I2C1: { enabled: true, params: {} },
          ADC1: { enabled: true, params: {} },
        },
      },
      '48MHZ_HSI',
    ),
  },
  {
    id: 'ch32h417-dual',
    chip: 'CH32H417QEU6',
    runtime: 'blocking',
    note: 'H417 双核 workspace（400MHz HSI）· v3f 主核 USART1/ADC/GPIO，v5f 从核骨架',
    config: baselineConfig(
      'CH32H417QEU6',
      {
        projectName: 'm20-h417-dual',
        features: { embassy: false, debugPrint: true },
        pins: [
          ledPin('PB2'),
          ...usartPins('PA9', 'PA10', 'USART1', 7),
          adcPin('PA0', 'ADC_IN0'),
        ],
        peripherals: {
          USART1: { enabled: true, params: { baudrate: 115200 } },
          ADC1: { enabled: true, params: {} },
        },
      },
      '400MHZ_HSI',
    ),
  },
  {
    id: 'ch582m-ble',
    chip: 'CH582M',
    runtime: 'embassy',
    note: 'CH582M ch5xx-hal · 80MHz PLL · BLE peripheral（wchble + Trouble）',
    config: baselineConfig(
      'CH582M',
      {
        projectName: 'm20-ch582m-ble',
        features: { embassy: true, debugPrint: true, ble: true },
        // BLE 控制台引脚来自数据（UART1/PA9），只额外放一个 LED 验证 GPIO 与 BLE 共存。
        pins: [ledPin('PB0')],
        peripherals: {},
        ble: { ...DEFAULT_BLE_CONFIG },
      },
      '80MHZ_PLL',
    ),
  },
]