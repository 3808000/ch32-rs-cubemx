import { createPinia, setActivePinia } from 'pinia'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { useProjectStore } from '@/controllers/project'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { preflight } from '@/model/preflight'
import type { ProjectConfig } from '@/model/types'
import { parseProjectFile } from '@/services/projectFile'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

const base = EXPORT_BASELINE_CASES.find(({ id }) => id === 'ch32v203-embassy')!.config
const data = getDeviceData(base.chip)
afterEach(() => vi.unstubAllGlobals())

function expectInvalid(config: ProjectConfig, path: string) {
  const parsed = parseProjectFile(JSON.stringify(config))
  expect(parsed).toEqual({ error: expect.stringContaining(path) })
  const report = preflight(config, data)
  expect(report.errors.some(e => e.message.includes(path))).toBe(true)
  const result = generateProject(config, data)
  expect(result.files).toEqual([])
  expect(result.errors.some(e => e.message.includes(path))).toBe(true)
}

describe('工程输入校验', () => {
  it.each([
    ['peripherals.USART1', { peripherals: { USART1: null } }],
    ['dma[0]', { dma: [null] }],
    ['dma[0].channel', { dma: [{ peripheral: 'USART1_TX', channel: '1' }] }],
    ['pins[0].label', { pins: [{ pin: 'PA0', mode: 'OUTPUT', label: 12 }] }],
    ['peripherals.SPI1.remap', { peripherals: { SPI1: { enabled: true, params: {}, remap: -1 } } }],
  ] as const)('拒绝损坏的 %s，保留已打开工程', async (path, patch) => {
    const config = { ...base, ...patch } as unknown as ProjectConfig
    expectInvalid(config, path)
    vi.stubGlobal('localStorage', { getItem: () => JSON.stringify(config), setItem: vi.fn() })
    setActivePinia(createPinia())
    const store = useProjectStore()
    store.openConfig(base, null)
    const before = JSON.stringify(store.config)
    await expect(store.switchProject({ kind: 'config', config })).rejects.toThrow(path)
    expect(store.restore()).toBe(false)
    expect(JSON.stringify(store.config)).toBe(before)
  })

  it.each([
    ['USART1', 'wordLength', 'DataBits7'],
    ['USART1', 'baudrate', 115200.3],
    ['USART1', 'detectPreviousOverrun', 1],
    ['SPI1', 'mode', 'MODE_4'],
    ['SPI1', 'frequency', -1],
    ['I2C1', 'speed', 123],
    ['ADC1', 'sampleTime', 'INVALID'],
  ] as const)('按器件描述检查 %s.%s', (id, key, value) => {
    const peripherals = { ...base.peripherals, [id]: { enabled: true, params: { [key]: value } } }
    expectInvalid({ ...base, peripherals }, `peripherals.${id}.params.${key}`)
  })

  it('隐式启用的 USART 也按描述校验，同一字长在其他器件可合法', () => {
    const params = { wordLength: 'DataBits7' }
    const pins = [{ pin: 'PA9', mode: 'AF' as const, function: 'USART1_TX', params: {} }]
    expectInvalid({ ...base, pins, peripherals: { USART1: { enabled: false, params } } }, 'peripherals.USART1.params.wordLength')
    const peripherals = { UART0: { enabled: true, params: { dataBits: 'DataBits7' } } }
    expect(parseProjectFile(JSON.stringify({ chip: 'CH582M', version: 1, peripherals }))).toHaveProperty('config')
  })
})

describe('跨入口参数一致性', () => {
  it.each([
    ['interrupts[0].priority', { irq: 'TIM2', enabled: true, priority: 1.5 }],
    ['interrupts[0].priority', { irq: 'TIM2', enabled: true, priority: -1 }],
    ['interrupts[0].enabled', { irq: 'TIM2', enabled: 'true', priority: 1 }],
  ] as const)('非法 %s 被明确拒绝', (path, entry) => {
    expectInvalid({ ...base, interrupts: [entry] } as unknown as ProjectConfig, path)
  })

  it('非数组解锁列表不能绕过特殊引脚保护或触发异常', () => {
    const config = { ...base, unlockedPins: {}, pins: [{ pin: 'PA13', mode: 'INPUT', params: {} }] } as unknown as ProjectConfig
    expect(preflight(config, data).errors[0].message).toContain('unlockedPins')
    expect(generateProject(config, data).errors[0].message).toContain('unlockedPins')
  })

  it('CH582M 缺省 features 时仍能渲染，显式 null 返回字段错误', () => {
    const chip = 'CH582M'
    const device = getDeviceData(chip)
    const config = { ...base, chip, peripherals: {}, pins: [], clock: undefined, features: undefined } as unknown as ProjectConfig
    expect(preflight(config, device).errors).toEqual([])
    expect(generateProject(config, device).files.length).toBeGreaterThan(0)
    const malformed = { ...config, features: null } as unknown as ProjectConfig
    expect(preflight(malformed, device).errors[0].message).toContain('features')
    expect(generateProject(malformed, device).errors[0].message).toContain('features')
  })

  it('旧下拉框保存的数值选项恢复成器件表中的数字，仅接受精确匹配', () => {
    const parse = (speed: string) => parseProjectFile(JSON.stringify({
      ...base, peripherals: { I2C1: { enabled: true, params: { speed } } },
    }))
    expect(parse('400000')).toMatchObject({ config: { peripherals: { I2C1: { params: { speed: 400000 } } } } })
    expect(parse('4e5')).toEqual({ error: expect.stringContaining('peripherals.I2C1.params.speed') })
  })
})
