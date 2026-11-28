// BLE 冲突规则单元测试（M12，契约 D3/D7；M19.5 唯一栈 wchble + Trouble）：
// 覆盖各冲突码的触发/不触发、设备名 UTF-8 字节边界、MAC 格式与"BLE 未启用零冲突"。
// M19.5：BLE 不再强绑 embassy（wchble 生成用协作轮询）；设备无 BLE 能力明确阻塞。
// 注：fixture 省略 halBackend 时按旧工程解析为 legacy ch58x-hal——HAL 侧导出阻塞
// 由 legacy 生成器负责，本规则不重复拦截（避免双重报错）。
import { describe, expect, it } from 'vitest'
import type { BleConfig, Conflict, PinAssignment, ProjectConfig, PeripheralState } from '@/model/types'
import { DEFAULT_BLE_CONFIG } from '@/model/types/project'
import { checkConflicts } from '@/model/conflicts'
import { getDeviceData } from '@/model/device'
import { defaultClock, presetToConfig } from '@/model/clock'

const data = getDeviceData('CH582M')
const v003 = getDeviceData('CH32V003F4P6')

function ble(overrides: Partial<BleConfig> = {}): BleConfig {
  return { ...DEFAULT_BLE_CONFIG, ...overrides }
}

function pin(name: string, mode: PinAssignment['mode'] = 'INPUT'): PinAssignment {
  return { pin: name, mode, params: {} }
}

function makeConfig(
  opts: {
    chip?: string
    halBackend?: string
    pins?: PinAssignment[]
    features?: ProjectConfig['features']
    bleConfig?: BleConfig
    peripherals?: Record<string, PeripheralState>
  } = {},
): ProjectConfig {
  const chip = opts.chip ?? 'CH582M'
  const device = getDeviceData(chip)
  // 缺省应用 BLE 验证过的系统时钟预设，排除 BLE_SYSCLK_UNSUPPORTED 噪声
  const preset = device.clock.presets.find((item) => item.id === device.peripherals.ble?.clockPreset)
  return {
    version: 1,
    chip,
    projectName: 'ble-test',
    // 省略 halBackend：历史 cube.json 兼容路径（resolveHalBackend → legacy）
    ...(opts.halBackend ? { halBackend: opts.halBackend } : {}),
    pins: opts.pins ?? [],
    naming: { prefix: '' },
    peripherals: opts.peripherals ?? {},
    clock: preset ? presetToConfig(device.clock, preset, defaultClock(device.clock)) : undefined,
    features: opts.features ?? { embassy: true, debugPrint: false, ble: true },
    hal: { rev: 'test' },
    ble: opts.bleConfig ?? ble(),
  }
}

function byCode(out: Conflict[], code: string): Conflict[] {
  return out.filter((c) => c.code === code)
}

function bleCodes(out: Conflict[]): string[] {
  return out.filter((c) => c.code.startsWith('BLE_')).map((c) => c.code)
}

describe('BLE 未启用', () => {
  it('features.ble=false → 即使 embassy 关闭、PA10 被占、自定义 MAC 非法也零 BLE 冲突', () => {
    const out = checkConflicts(
      makeConfig({
        pins: [pin('PA10')],
        features: { embassy: false, debugPrint: false, ble: false },
        bleConfig: ble({ macSource: 'custom', mac: 'not-a-mac' }),
      }),
      data,
    )
    expect(bleCodes(out)).toEqual([])
  })

  it('无 ble 字段（旧工程）→ 零 BLE 冲突', () => {
    const cfg = makeConfig({ features: { embassy: false, debugPrint: true } })
    delete cfg.ble
    const out = checkConflicts(cfg, data)
    expect(bleCodes(out)).toEqual([])
  })
})

describe('运行时解耦（M19.5：删除 M12 强绑 embassy 的错误）', () => {
  it('ble 开、embassy 关 → 零 BLE 冲突（wchble 生成用协作轮询，不依赖 embassy）', () => {
    const out = checkConflicts(
      makeConfig({ features: { embassy: false, debugPrint: false, ble: true } }),
      data,
    )
    expect(bleCodes(out)).toEqual([])
  })

  it('ble + embassy 同开 → 同样零 BLE 冲突（运行时偏好独立保留）', () => {
    const out = checkConflicts(makeConfig(), data)
    expect(bleCodes(out)).toEqual([])
  })
})

describe('设备能力与 HAL 阻塞分工（M19.5）', () => {
  it('无 BLE 能力的器件开启 BLE → BLE_BACKEND_UNSUPPORTED error，其余 BLE 规则不再触发', () => {
    const out = checkConflicts(
      makeConfig({ chip: 'CH32V003F4P6', features: { embassy: false, debugPrint: false, ble: true } }),
      v003,
    )
    const c = byCode(out, 'BLE_BACKEND_UNSUPPORTED')
    expect(c).toHaveLength(1)
    expect(c[0].level).toBe('error')
    expect(c[0].message).toContain('未声明 BLE 能力')
    expect(bleCodes(out)).toEqual(['BLE_BACKEND_UNSUPPORTED'])
  })

  it('fixture 省略 halBackend（按旧工程走 ch58x-hal）→ 规则不重复阻塞 HAL（留给 legacy 生成器）', () => {
    const cfg = makeConfig()
    expect(cfg.halBackend).toBeUndefined()
    const out = checkConflicts(cfg, data)
    expect(byCode(out, 'BLE_BACKEND_UNSUPPORTED')).toHaveLength(0)
  })

  it('显式 legacy halBackend → 规则同样不报 HAL 阻塞（导出阻塞由 legacy 生成器负责）', () => {
    const out = checkConflicts(makeConfig({ halBackend: 'ch58x-hal' }), data)
    expect(byCode(out, 'BLE_BACKEND_UNSUPPORTED')).toHaveLength(0)
  })
})

describe('BLE_LSE_PIN_IN_USE', () => {
  it('正：PA10 有任何 assignment → error，pins 含 PA10', () => {
    const out = checkConflicts(makeConfig({ pins: [pin('PA10')] }), data)
    const c = byCode(out, 'BLE_LSE_PIN_IN_USE')
    expect(c).toHaveLength(1)
    expect(c[0].level).toBe('error')
    expect(c[0].pins).toEqual(['PA10'])
    expect(c[0].message).toContain('X32KI')
  })

  it('正：PA10 + PA11 同时被占 → pins 按 PA10/PA11 顺序列出', () => {
    const out = checkConflicts(makeConfig({ pins: [pin('PA11', 'OUTPUT'), pin('PA10')] }), data)
    expect(byCode(out, 'BLE_LSE_PIN_IN_USE')[0].pins).toEqual(['PA10', 'PA11'])
  })

  it('正：RESERVED 标记也算 assignment（仍然占用）', () => {
    const out = checkConflicts(makeConfig({ pins: [pin('PA11', 'RESERVED')] }), data)
    expect(byCode(out, 'BLE_LSE_PIN_IN_USE')).toHaveLength(1)
  })

  it('反：未分配 PA10/PA11 → 无该错误', () => {
    const out = checkConflicts(makeConfig({ pins: [pin('PA4', 'ANALOG'), pin('PA9')] }), data)
    expect(byCode(out, 'BLE_LSE_PIN_IN_USE')).toHaveLength(0)
  })
})

describe('BLE_NAME_TOO_LONG', () => {
  it('peripheral 边界：26 字节（扫描响应恰好 31）→ 无错误', () => {
    const name = 'A'.repeat(26)
    const out = checkConflicts(makeConfig({ bleConfig: ble({ deviceName: name }) }), data)
    expect(byCode(out, 'BLE_NAME_TOO_LONG')).toHaveLength(0)
  })

  it('peripheral 边界：27 字节（扫描响应 32）→ error，提示 31/26 字节', () => {
    const name = 'A'.repeat(27)
    const out = checkConflicts(makeConfig({ bleConfig: ble({ deviceName: name }) }), data)
    const c = byCode(out, 'BLE_NAME_TOO_LONG')
    expect(c).toHaveLength(1)
    expect(c[0].level).toBe('error')
    expect(c[0].message).toContain('27 字节')
    expect(c[0].message).toContain('31')
    expect(c[0].message).toContain('26')
  })

  it('broadcaster 边界：29 字节无错误 / 30 字节 error（上限 29）', () => {
    const ok = checkConflicts(
      makeConfig({ bleConfig: ble({ role: 'broadcaster', deviceName: 'A'.repeat(29) }) }),
      data,
    )
    expect(byCode(ok, 'BLE_NAME_TOO_LONG')).toHaveLength(0)

    const bad = checkConflicts(
      makeConfig({ bleConfig: ble({ role: 'broadcaster', deviceName: 'A'.repeat(30) }) }),
      data,
    )
    const c = byCode(bad, 'BLE_NAME_TOO_LONG')
    expect(c).toHaveLength(1)
    expect(c[0].message).toContain('29')
  })

  it('observer：不广播名字，200 字节（<248）→ 无错误', () => {
    const out = checkConflicts(
      makeConfig({ bleConfig: ble({ role: 'observer', deviceName: 'A'.repeat(200) }) }),
      data,
    )
    expect(byCode(out, 'BLE_NAME_TOO_LONG')).toHaveLength(0)
  })

  it('多字节：9 个汉字 = 27 UTF-8 字节 → error（按字节而非字符计数）', () => {
    const out = checkConflicts(makeConfig({ bleConfig: ble({ deviceName: '蓝牙设备名称啊测试' }) }), data)
    const c = byCode(out, 'BLE_NAME_TOO_LONG')
    expect(c).toHaveLength(1)
    expect(c[0].message).toContain('27 字节')
  })

  it('GAP 上限：249 字节 → error，提示 248 字节上限', () => {
    const out = checkConflicts(makeConfig({ bleConfig: ble({ deviceName: 'A'.repeat(249) }) }), data)
    const c = byCode(out, 'BLE_NAME_TOO_LONG')
    expect(c).toHaveLength(1)
    expect(c[0].message).toContain('249 字节')
    expect(c[0].message).toContain('248')
  })

  it('反：缺省名 CH582M → 无错误', () => {
    const out = checkConflicts(makeConfig(), data)
    expect(byCode(out, 'BLE_NAME_TOO_LONG')).toHaveLength(0)
  })
})

describe('BLE_MAC_INVALID', () => {
  it('正：custom + 只有 5 段 → error，message 给出格式示例', () => {
    const out = checkConflicts(
      makeConfig({ bleConfig: ble({ macSource: 'custom', mac: 'AA:BB:CC:DD:EE' }) }),
      data,
    )
    const c = byCode(out, 'BLE_MAC_INVALID')
    expect(c).toHaveLength(1)
    expect(c[0].level).toBe('error')
    expect(c[0].message).toContain('C2:11:22:33:44:55')
  })

  it('正：custom 但 mac 缺失 → error', () => {
    const out = checkConflicts(makeConfig({ bleConfig: ble({ macSource: 'custom' }) }), data)
    expect(byCode(out, 'BLE_MAC_INVALID')).toHaveLength(1)
  })

  it('正：custom + 非 hex 字符 → error', () => {
    const out = checkConflicts(
      makeConfig({ bleConfig: ble({ macSource: 'custom', mac: 'GG:BB:CC:DD:EE:FF' }) }),
      data,
    )
    expect(byCode(out, 'BLE_MAC_INVALID')).toHaveLength(1)
  })

  it('反：custom + CA:BB:CC:DD:EE:FF → 无错误', () => {
    const out = checkConflicts(
      makeConfig({ bleConfig: ble({ macSource: 'custom', mac: 'CA:BB:CC:DD:EE:FF' }) }),
      data,
    )
    expect(byCode(out, 'BLE_MAC_INVALID')).toHaveLength(0)
  })

  it('反：custom + 小写/短横线格式 ca-bb-cc-dd-ee-ff → 无错误', () => {
    const out = checkConflicts(
      makeConfig({ bleConfig: ble({ macSource: 'custom', mac: 'ca-bb-cc-dd-ee-ff' }) }),
      data,
    )
    expect(byCode(out, 'BLE_MAC_INVALID')).toHaveLength(0)
  })

  it('反：factory/default 来源即使 mac 字段有垃圾 → 无错误', () => {
    for (const macSource of ['factory', 'default'] as const) {
      const out = checkConflicts(
        makeConfig({ bleConfig: ble({ macSource, mac: 'garbage' }) }),
        data,
      )
      expect(byCode(out, 'BLE_MAC_INVALID')).toHaveLength(0)
    }
  })
})
