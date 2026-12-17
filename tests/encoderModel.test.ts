import { describe, expect, it } from 'vitest'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { resolveEncoder } from '@/model/peripherals/encoder'
import { peripheralReadouts } from '@/model/peripherals/readouts'
import { preflight } from '@/model/preflight'
import type { ProjectConfig } from '@/model/types'
import { parseProjectFile } from '@/services/projectFile'

const chip = 'CH32V203C8T6'
const data = getDeviceData(chip)
const desc = findPeripheralDescriptor(data.peripherals, 'TIM2')!
const phaseA = { pin: 'PA0', mode: 'AF', function: 'TIM2_CH1', remap: 0, params: {} } as const
const phaseB = { pin: 'PA1', mode: 'AF', function: 'TIM2_CH2', remap: 0, params: {} } as const
const base: ProjectConfig = {
  chip, version: 1, projectName: 'encoder', naming: { prefix: '' }, hal: { rev: '' },
  features: { embassy: false, debugPrint: false }, pins: [phaseA, phaseB],
  peripherals: { TIM2: { enabled: true, params: { opMode: 'encoder' } } },
}

function params(values: Record<string, number | string>) {
  return { peripherals: { TIM2: { enabled: true, params: { opMode: 'encoder', ...values } } } }
}

describe('定时器双相正交输入', () => {
  it('默认不上拉，零滤波，双相输入与 PWM、更新中断互斥', () => {
    const usage = derivePeripheralUsage(base, data).find(u => u.id === 'TIM2')!
    expect(resolveEncoder(base, data, desc, usage)).toEqual({
      errors: [], plan: { ch1: 'PA0', ch2: 'PA1', remap: 0, pull: 'None', filter: 0 },
    })
    const rows = peripheralReadouts(base, data, 'TIM2')
    expect(rows.map(r => r.label)).toEqual(['计数方式', '计数范围'])
    expect(preflight(base, data).errors).toEqual([])
    const result = generateProject(base, data)
    expect(result.errors).toEqual([])
    const paths = result.files.map(f => f.path)
    expect(paths).toContain('src/generated/encoder.rs')
    for (const name of ['pwm', 'timer', 'irq']) expect(paths).not.toContain(`src/generated/${name}.rs`)
    const init = result.files.find(f => f.path.endsWith('generated/mod.rs'))!.content
    expect(init.match(/p\.TIM2\b/g)).toHaveLength(1)
    expect(init).not.toContain('bind_interrupts!')
  })

  it('保留模式参数，忽略当前不可见的占空比和频率', () => {
    const config = { ...base, ...params({ encoderFilter: 15, encoderPull: 'Down', frequencyHz: 0, dutyPercent: 101 }) }
    const result = generateProject(config, data)
    expect(result.errors).toEqual([])
    const saved = parseProjectFile(result.files.find(f => f.path === 'cube.json')!.content)
    expect(saved).toMatchObject({ config: { peripherals: config.peripherals, pins: config.pins } })
  })

  it.each([
    ['encoder', [phaseA, phaseB], 'encoderFilter=0, encoderPull=None, opMode=encoder', '正交编码器输入'],
    ['pwm', [phaseA], 'dutyPercent=25, frequencyHz=1000, opMode=pwm', '定时器 PWM 输出'],
    ['update', [], 'frequencyHz=1000, opMode=update', '定时器周期更新中断'],
  ] as const)('%s 模式的 README 和 HTML 只列生效参数', (opMode, pins, expected, description) => {
    const config = {
      ...base, ...params({ opMode }), pins: [...pins],
      interrupts: opMode === 'update' ? [{ irq: 'TIM2', enabled: true, priority: 4 }] : [],
    }
    const result = generateProject(config, data, { htmlReport: true })
    expect(result.errors).toEqual([])
    const readme = result.files.find(f => f.path === 'README.md')!.content
    const html = result.files.find(f => f.path === 'report.html')!.content
    expect(readme).toContain(description)
    expect(readme).toContain(`| ${expected} |`)
    expect(html).toContain(`<td>${expected}</td>`)
  })

  it.each([
    ['REMAP_UNDEFINED', { pins: [phaseA] }],
    ['REMAP_UNDEFINED', { pins: [phaseB] }],
    ['PIN_CONSUMED_TWICE', { pins: [phaseA, { pin: 'PA1', mode: 'OUTPUT', params: {} }] }],
    ['REMAP_MISMATCH', { pins: [phaseA, { ...phaseB, remap: 2 }] }],
    ['REMAP_MISMATCH', { pins: [phaseA, { ...phaseB, pin: 'PB3', remap: 1 }] }],
    ['TIMER_RUNTIME_CONFLICT', { features: { embassy: true, debugPrint: false } }],
    ['PERIPHERAL_DRIVER_UNSUPPORTED', { halBackend: 'ch5xx-hal' }],
    ['PERIPHERAL_PARAM_INVALID', params({ encoderFilter: 16 })],
    ['PERIPHERAL_PARAM_INVALID', params({ encoderFilter: 1.5 })],
    ['PERIPHERAL_PARAM_INVALID', params({ encoderPull: 'Bad' })],
    ['PERIPHERAL_PARAM_INVALID', params({ opMode: 'unsupported' })],
    ['TIMER_MODE_CONFLICT', { peripherals: {}, pins: [{ pin: 'PA2', mode: 'AF', function: 'TIM2_CH3', params: {} }] }],
    ['TIMER_MODE_CONFLICT', params({ opMode: 'pwm' })],
    ['TIMER_MODE_CONFLICT', { pins: [phaseA, phaseB, { pin: 'PA2', mode: 'AF', function: 'TIM2_CH3', params: {} }] }],
  ] satisfies [string, Partial<ProjectConfig>][])('预检和生成均拦截 %s', (code, overrides) => {
    const config = { ...base, ...overrides }
    expect(preflight(config, data).errors).toContainEqual(expect.objectContaining({
      code, target: expect.objectContaining({ peripheral: 'TIM2' }),
    }))
    const result = generateProject(config, data)
    expect(result.errors.some(e => e.code === code)).toBe(true)
    expect(result.files).toEqual([])
  })
})
