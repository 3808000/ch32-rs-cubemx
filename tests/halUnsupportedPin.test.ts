// 通用冲突规则 HAL_PIN_UNSUPPORTED：数据层标记 halUnsupported 的引脚一旦被分配即 error。
// 现行数据已无 halUnsupported 引脚（PB17 由 ch5xx-hal 完整支持）；正例在真实 CH582M 数据上注入标记。
import { describe, it, expect } from 'vitest'
import type { Conflict, DeviceData, PinAssignment, PinMode, ProjectConfig } from '@/model/types'
import { checkConflicts } from '@/model/conflicts'
import { getDeviceData } from '@/model/device'
import { generateProject } from '@/model/codegen'

const ch582 = getDeviceData('CH582M')
const v003 = getDeviceData('CH32V003F4P6')
/** CH582M 真实引脚表 + 一个测试用 halUnsupported 标记（PA7）。 */
const marked: DeviceData = {
  ...ch582,
  chip: {
    ...ch582.chip,
    pins: ch582.chip.pins.map((p) => (p.name === 'PA7' ? { ...p, halUnsupported: 'test: HAL 无 Pin impl' } : p)),
  },
}

function makeConfig(pins: PinAssignment[], chip = 'CH582M'): ProjectConfig {
  return {
    version: 1,
    chip,
    projectName: 'test-project',
    pins,
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: true },
    hal: { rev: 'test' },
  }
}

function pin(name: string, mode: PinMode, function_?: string): PinAssignment {
  return { pin: name, mode, function: function_, params: {} }
}

function halUnsupported(conflicts: Conflict[]): Conflict[] {
  return conflicts.filter((c) => c.code === 'HAL_PIN_UNSUPPORTED')
}

describe('HAL_PIN_UNSUPPORTED（注入 PA7 标记）', () => {
  it('正：带标记的 PA7 分配为 OUTPUT → error，message 含引脚名与原因，pins 归属正确', () => {
    const out = checkConflicts(makeConfig([pin('PA7', 'OUTPUT')]), marked)
    const hits = halUnsupported(out)
    expect(hits).toHaveLength(1)
    expect(hits[0].level).toBe('error')
    expect(hits[0].pins).toEqual(['PA7'])
    expect(hits[0].message).toContain('PA7')
  })

  it('反：未分配 PA7（只配置 PB9）→ 无 HAL_PIN_UNSUPPORTED', () => {
    const out = checkConflicts(makeConfig([pin('PB9', 'OUTPUT')]), marked)
    expect(halUnsupported(out)).toEqual([])
  })

  it('反：其它芯片无 halUnsupported 数据 → 分配引脚不受影响', () => {
    expect(v003.chip.pins.every((p) => !p.halUnsupported)).toBe(true)
    const out = checkConflicts(makeConfig([pin('PC0', 'OUTPUT')], 'CH32V003F4P6'), v003)
    expect(halUnsupported(out)).toEqual([])
  })

  it('与现有规则链共存：PA7 重复分配 → HAL_PIN_UNSUPPORTED 只报一次且仍有 DUPLICATE_PIN', () => {
    const out = checkConflicts(makeConfig([pin('PA7', 'OUTPUT'), pin('PA7', 'INPUT')]), marked)
    expect(halUnsupported(out)).toHaveLength(1)
    expect(out.filter((c) => c.code === 'DUPLICATE_PIN')).toHaveLength(1)
  })

  it('合法引脚与标记引脚混合：除 HAL_PIN_UNSUPPORTED 外无其它 error', () => {
    const out = checkConflicts(makeConfig([pin('PB9', 'OUTPUT'), pin('PA7', 'OUTPUT')]), marked)
    expect(halUnsupported(out)).toHaveLength(1)
    expect(out.filter((c) => c.level === 'error')).toHaveLength(1)
  })

  it('halUnsupported 为空字符串视为未标记（非空才报）', () => {
    const synthetic = {
      ...marked,
      chip: { ...marked.chip, pins: marked.chip.pins.map((p) => (p.name === 'PA7' ? { ...p, halUnsupported: '' } : p)) },
    }
    const out = checkConflicts(makeConfig([pin('PB17', 'OUTPUT')]), synthetic)
    expect(halUnsupported(out)).toEqual([])
  })
})

describe('真实 CH582M PB17 在 ch5xx-hal 下可用', () => {
  it('数据层无 halUnsupported 标记，分配为 OUTPUT 不触发 HAL_PIN_UNSUPPORTED', () => {
    const pb17 = ch582.chip.pins.find((p) => p.name === 'PB17')!
    expect(pb17.halUnsupported).toBeUndefined()
    const out = checkConflicts(makeConfig([pin('PB17', 'OUTPUT')]), ch582)
    expect(halUnsupported(out)).toEqual([])
  })

  it('ch5xx 生成 PB17 的 Output::new(pb17, Level::Low, Speed::Low)', () => {
    const config: ProjectConfig = {
      ...makeConfig([pin('PB17', 'OUTPUT')]),
      halBackend: 'ch5xx-hal',
      pins: [{ pin: 'PB17', mode: 'OUTPUT', params: { outputType: 'PUSH_PULL', speed: 'LOW', level: 'LOW' } }],
    }
    const result = generateProject(config, ch582)
    expect(result.errors).toEqual([])
    const pins = result.files.find((file) => file.path === 'src/generated/pins.rs')?.content ?? ''
    expect(pins).toContain('hal::peripherals::PB17')
    expect(pins).toContain('Output::new(pb17, Level::Low, Speed::Low)')
  })
})
