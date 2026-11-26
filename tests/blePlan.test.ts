// M19 19.4：wchble 生成计划（广播数据、地址、UUID、拒绝路径）。
import { describe, expect, it } from 'vitest'
import { planBle } from '@/model/codegen/ch5xx/ble'
import { DEFAULT_BLE_CONFIG } from '@/model/types/project'
import type { ProjectConfig } from '@/model/types'

function config(patch: Partial<ProjectConfig> = {}, ble: Partial<typeof DEFAULT_BLE_CONFIG> = {}): ProjectConfig {
  return {
    version: 1,
    chip: 'CH582M',
    projectName: 'ble-plan',
    pins: [],
    naming: { prefix: '' },
    peripherals: {},
    features: { embassy: true, debugPrint: false, ble: true },
    hal: { rev: 'test' },
    ble: { ...DEFAULT_BLE_CONFIG, ...ble },
    ...patch,
  }
}

describe('planBle：广播与地址', () => {
  it('短名进入广播包，扫描响应为空', () => {
    const { plan, error } = planBle(config({}, { deviceName: 'cube-ble', serviceUuid16: 0x1234 }))
    expect(error).toBeUndefined()
    // flags(3) + uuid16(4) + name TLV(2 + 8)
    expect(plan!.advData).toHaveLength(17)
    expect(plan!.advData.slice(0, 3)).toEqual([0x02, 0x01, 0x06])
    expect(plan!.advData.slice(3, 7)).toEqual([0x03, 0x03, 0x34, 0x12])
    expect(plan!.advData[7]).toBe(8 + 1)
    expect(plan!.advData[8]).toBe(0x09)
    expect(plan!.scanData).toEqual([])
  })

  it('长名放不下广播包时进入扫描响应', () => {
    const name = 'x'.repeat(26)
    const { plan } = planBle(config({}, { deviceName: name }))
    expect(plan!.advData).toHaveLength(7)
    expect(plan!.scanData.length).toBe(2 + 26)
    expect(plan!.notes.join(' ')).toContain('扫描响应')
  })

  it('扫描响应仍放不下 → 报错', () => {
    const { plan, error } = planBle(config({}, { deviceName: 'y'.repeat(40) }))
    expect(plan).toBeUndefined()
    expect(error).toContain('设备名')
  })

  it('自定义 MAC 反转为 LSB first；缺省用固定静态地址', () => {
    const custom = planBle(config({}, { macSource: 'custom', mac: 'CA:BB:CC:DD:EE:FF' }))
    expect(custom.plan!.address).toEqual([0xff, 0xee, 0xdd, 0xcc, 0xbb, 0xca])
    const factory = planBle(config({}, { macSource: 'factory' }))
    expect(factory.plan!.address).toEqual([0x03, 0x02, 0x58, 0xee, 0xff, 0xc1])
    expect(factory.plan!.notes.join(' ')).toContain('固定测试地址 C1:FF:EE:58:02:03')
  })

  it.each(['zz:11', 'A2:11:22:33:44:55', 'C0:00:00:00:00:00', 'FF:FF:FF:FF:FF:FF'])(
    '非法静态随机地址 %s → 错误',
    (mac) => {
      const { code, error } = planBle(config({}, { macSource: 'custom', mac }))
      expect(code).toBe('BLE_MAC_INVALID')
      expect(error).toContain('静态随机地址')
    },
  )
})

describe('planBle：拒绝路径', () => {
  it('非 peripheral 角色 → BLE_ROLE_UNSUPPORTED', () => {
    const out = planBle(config({}, { role: 'observer' }))
    expect(out.plan).toBeUndefined()
    expect(out.code).toBe('BLE_ROLE_UNSUPPORTED')
  })

  it('LSI 32K → BLE_CLOCK_UNSUPPORTED', () => {
    const out = planBle(config({}, { clock32k: 'lsi' }))
    expect(out.plan).toBeUndefined()
    expect(out.code).toBe('BLE_CLOCK_UNSUPPORTED')
  })

  it('广播间隔夹到 20..10240 ms', () => {
    expect(planBle(config({}, { advIntervalMs: 5 })).plan!.intervalMs).toBe(20)
    expect(planBle(config({}, { advIntervalMs: 99999 })).plan!.intervalMs).toBe(10240)
  })
})