import { describe, expect, it } from 'vitest'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { timerPeriod } from '@/model/peripherals/timer'
import { peripheralReadouts } from '@/model/peripherals/readouts'
import { preflight } from '@/model/preflight'
import type { ProjectConfig } from '@/model/types'
import { parseProjectFile } from '@/services/projectFile'

const chip = 'CH32V203C8T6'
const data = getDeviceData(chip)
const base: ProjectConfig = {
  chip, version: 1, projectName: 'timer-update', naming: { prefix: '' }, hal: { rev: '' },
  features: { embassy: false, debugPrint: false },
  pins: [{ pin: 'PA0', mode: 'OUTPUT', params: {} }],
  peripherals: { TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 1000 } } },
  interrupts: [{ irq: 'tim2', enabled: true, priority: 4 }],
}

describe('TIM 更新中断与 PWM 的资源隔离', () => {
  it('16 位更新事件可用完整的 65536 个计数，PWM 预留比较值', () => {
    expect(timerPeriod(65_536_000, 1000, 16, 'update')).toMatchObject({ prescaler: 0, reload: 65535 })
    expect(timerPeriod(65_536_000, 1000, 16, 'pwm')).toMatchObject({ prescaler: 1, reload: 32767 })
  })

  it('无需 AF，不占用 PA0，不计算占空比，可保存并重新打开', () => {
    const usage = derivePeripheralUsage(base, data).find(u => u.id === 'TIM2')
    expect(usage).toMatchObject({ enabled: true, pins: [], remap: null })
    expect(preflight(base, data).errors).toEqual([])
    const rows = peripheralReadouts(base, data, 'TIM2')
    expect(rows).toContainEqual({ label: '更新频率', value: '1 kHz' })
    expect(rows.some(row => row.label.includes('占空比'))).toBe(false)
    const result = generateProject(base, data)
    expect(result.errors).toEqual([])
    const paths = result.files.map(f => f.path)
    expect(paths).toContain('src/generated/timer.rs')
    expect(paths).not.toContain('src/generated/pwm.rs')
    const init = result.files.find(f => f.path === 'src/generated/mod.rs')!.content
    expect(init.indexOf('irq::init();')).toBeGreaterThan(init.indexOf('timer::init_tim2(p.TIM2)'))
    const irq = result.files.find(f => f.path === 'src/generated/irq.rs')!.content
    expect(irq.indexOf('TIM2.set_priority(Priority::P4)')).toBeGreaterThan(-1)
    expect(irq.indexOf('TIM2.enable()')).toBeGreaterThan(irq.indexOf('TIM2.set_priority'))
    const parsed = parseProjectFile(result.files.find(f => f.path === 'cube.json')!.content)
    expect(parsed).toMatchObject({ config: { peripherals: base.peripherals, interrupts: [{ irq: 'TIM2', priority: 4 }] } })
  })

  it('更新模式只校验当前显示的参数，隐藏的 PWM 占空比不参与生成', () => {
    const config = { ...base, peripherals: {
      TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 1000, dutyPercent: -1 } },
    } }
    expect(preflight(config, data).errors).toEqual([])
    expect(generateProject(config, data).files.map(f => f.path)).toContain('src/generated/timer.rs')
  })

  it.each([
    ['PERIPHERAL_DRIVER_UNSUPPORTED', { halBackend: 'ch5xx-hal' }],
    ['TIMER_IRQ_REQUIRED', { interrupts: [] }],
    ['TIMER_IRQ_REQUIRED', { interrupts: [...base.interrupts!, { irq: 'TIM2', enabled: false, priority: 4 }] }],
    ['TIMER_RUNTIME_CONFLICT', { features: { embassy: true, debugPrint: false } }],
    ['TIMER_MODE_CONFLICT', { pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', params: {} }] }],
    ['TIMER_MODE_CONFLICT', { pins: [{ pin: 'PA1', mode: 'AF', function: 'TIM2_CH2', params: {} }] }],
    ['PERIPHERAL_PARAM_INVALID', { peripherals: { TIM2: { enabled: true, params: { opMode: 'update', frequencyHz: 200_000_000 } } } }],
  ] satisfies [string, Partial<ProjectConfig>][])('%s 预检和生成共同阻断', (code, overrides) => {
    const config = { ...base, ...overrides }
    expect(preflight(config, data).errors).toContainEqual(expect.objectContaining({
      code, target: expect.objectContaining({ peripheral: 'TIM2' }),
    }))
    const result = generateProject(config, data)
    expect(result.errors.some(e => e.code === code)).toBe(true)
    expect(result.files).toEqual([])
  })

  it('关闭时钟导出时提示依赖，旧工程未指定模式继续输出 PWM', () => {
    expect(preflight(base, data, { clock: false }).errors.some(e => e.code === 'TARGET_FEATURE_UNSUPPORTED')).toBe(true)
    const result = generateProject({ ...base, interrupts: [], peripherals: {},
      pins: [{ pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', params: {} }] }, data)
    expect(result.errors).toEqual([])
    expect(result.files.map(f => f.path)).toContain('src/generated/pwm.rs')
    expect(result.files.map(f => f.path)).not.toContain('src/generated/timer.rs')
  })
})
