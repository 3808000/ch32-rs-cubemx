// 第 6 项命名统一：两后端 Rust 标识符（前缀 / 关键字 / 空回退 / 最终重名）+ Cargo 包名。
import { describe, expect, it } from 'vitest'
import type { CodegenResult, DeviceData, PinAssignment, PinMode, ProjectConfig } from '@/model/types'
import { getDeviceData } from '@/model/device'
import { mergeClockConfig } from '@/model/clock'
import { generateProject, sanitizePackageName } from '@/model/codegen'
import { checkConflicts, labelToIdent } from '@/model/conflicts'
import { isRustKeyword } from '@/model/naming'

const HAL_REV = 'a0863ebcc1082f64e508b73d3b944f119b0db77b'

function pin(pinName: string, mode: PinMode, over: Partial<PinAssignment> = {}): PinAssignment {
  return { pin: pinName, mode, params: {}, ...over }
}

function ch32Config(over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip: 'CH32V203C8T6',
    projectName: 'demo-app',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: HAL_REV },
    ...over,
  }
}

function ch5xxConfig(data: DeviceData, over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip: 'CH582M',
    halBackend: 'ch5xx-hal',
    projectName: 'ch582-demo',
    pins: [],
    naming: { prefix: '' },
    clock: mergeClockConfig(data.clock, {
      source: 'PLL',
      pllSource: 'HSE',
      pll: { div: 8 },
      ahb: 1,
      apb1: 1,
      apb2: 1,
    }),
    features: { embassy: false, debugPrint: false },
    hal: { rev: 'x' },
    ...over,
  }
}

function contentOf(r: CodegenResult, path: string): string {
  return r.files.find((f) => f.path === path)?.content ?? '<missing>'
}

/** 提取 pins.rs / exti.rs 的 pub 字段名（不含结构体声明与函数签名）。 */
function pubFields(rs: string): string[] {
  return [...rs.matchAll(/^\s*pub\s+([^:\s]+)\s*:/gm)].map((m) => m[1]!)
}

function expectValidUniqueIdents(names: string[]): void {
  for (const n of names) {
    expect(n).toMatch(/^[A-Za-z_][A-Za-z0-9_]*$/)
    expect(isRustKeyword(n)).toBe(false)
  }
  expect(new Set(names).size).toBe(names.length)
}

const v203 = getDeviceData('CH32V203C8T6')
const ch582 = getDeviceData('CH582M')

describe('Rust 标识符：关键字 / 空回退', () => {
  it('labelToIdent 转义 Rust 关键字，既有归一化不变', () => {
    expect(labelToIdent('type')).toBe('type_')
    expect(labelToIdent('self')).toBe('self_')
    expect(labelToIdent('LED_RUN')).toBe('led_run')
    expect(labelToIdent('2BTN')).toBe('_2_btn')
    expect(labelToIdent('_x_')).toBe('x')
  })

  it('中文标签保留展示文本，ch32 生成回退引脚名', () => {
    const cfg = ch32Config({ pins: [pin('PA0', 'OUTPUT', { label: '状态灯' })] })
    const r = generateProject(cfg, v203)
    expect(r.errors).toEqual([])
    const c = contentOf(r, 'src/generated/pins.rs')
    expect(c).toContain('pub pa0: Output')
    expect(c).not.toMatch(/pub\s+:/)
    // 展示标签原样保留在配置回读与 README
    expect(contentOf(r, 'cube.json')).toContain('"label": "状态灯"')
    expect(contentOf(r, 'README.md')).toContain('状态灯')
  })

  it('中文标签 ch5xx 同样回退引脚名', () => {
    const r = generateProject(
      ch5xxConfig(ch582, { pins: [pin('PB18', 'OUTPUT', { label: '状态灯' })] }),
      ch582,
    )
    expect(r.errors).toEqual([])
    const c = contentOf(r, 'src/generated/pins.rs')
    expect(c).toContain('pub pb18: hal::gpio::Output')
    expect(c).not.toMatch(/pub\s+:/)
  })

  it('关键字标签 ch32 生成转义字段名', () => {
    const r = generateProject(ch32Config({ pins: [pin('PA0', 'OUTPUT', { label: 'type' })] }), v203)
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toContain('type_')
    expectValidUniqueIdents(fields)
  })

  it('关键字标签 ch5xx 生成转义字段名', () => {
    const r = generateProject(
      ch5xxConfig(ch582, { pins: [pin('PB18', 'OUTPUT', { label: 'type' })] }),
      ch582,
    )
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toContain('type_')
    expectValidUniqueIdents(fields)
  })

  it('前缀与关键字组合：已合法的 app_type 保持不变', () => {
    const r = generateProject(
      ch32Config({ naming: { prefix: 'app' }, pins: [pin('PA0', 'OUTPUT', { label: 'type' })] }),
      v203,
    )
    expect(r.errors).toEqual([])
    expect(pubFields(contentOf(r, 'src/generated/pins.rs'))).toEqual(['app_type'])
  })

  it('合法前缀与标签输出不变', () => {
    const r = generateProject(
      ch32Config({ naming: { prefix: 'app' }, pins: [pin('PA0', 'OUTPUT', { label: 'LED_RUN' })] }),
      v203,
    )
    expect(r.errors).toEqual([])
    expect(pubFields(contentOf(r, 'src/generated/pins.rs'))).toEqual(['app_led_run'])
  })
})

describe('Rust 标识符：前缀规范化（两后端一致）', () => {
  it('非法前缀字符规范化为合法标识符（ch32）', () => {
    const r = generateProject(
      ch32Config({ naming: { prefix: 'my-prefix' }, pins: [pin('PA0', 'OUTPUT', { label: 'LED' })] }),
      v203,
    )
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toEqual(['my_prefix_led'])
    expectValidUniqueIdents(fields)
  })

  it('数字开头前缀规范化（ch5xx）', () => {
    const r = generateProject(
      ch5xxConfig(ch582, { naming: { prefix: '2bad' }, pins: [pin('PB18', 'OUTPUT', { label: 'LED' })] }),
      ch582,
    )
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toEqual(['_2bad_led'])
    expectValidUniqueIdents(fields)
  })

  it('前缀无法生成标识符时忽略（两后端）', () => {
    const c32 = generateProject(
      ch32Config({ naming: { prefix: '状态' }, pins: [pin('PA0', 'OUTPUT', { label: 'LED' })] }),
      v203,
    )
    const c5 = generateProject(
      ch5xxConfig(ch582, { naming: { prefix: '状态' }, pins: [pin('PB18', 'OUTPUT', { label: 'LED' })] }),
      ch582,
    )
    expect(pubFields(contentOf(c32, 'src/generated/pins.rs'))).toEqual(['led'])
    expect(pubFields(contentOf(c5, 'src/generated/pins.rs'))).toEqual(['led'])
  })

  it('前缀非法时在冲突检查中给出命名警告', () => {
    const out = checkConflicts(
      ch32Config({ naming: { prefix: 'my-prefix' }, pins: [pin('PA0', 'OUTPUT', { label: 'LED' })] }),
      v203,
    )
    expect(out.some((c) => c.code === 'RUST_IDENT_INVALID' && c.level === 'warning')).toBe(true)
  })
})

describe('Rust 标识符：最终字段重名', () => {
  it('重复标签 ch32 自动去重且保留警告', () => {
    const cfg = ch32Config({
      pins: [
        pin('PA0', 'OUTPUT', { label: 'LED_RUN' }),
        pin('PA1', 'OUTPUT', { label: 'LED_RUN' }),
      ],
    })
    const out = checkConflicts(cfg, v203)
    expect(out.some((c) => c.code === 'DUPLICATE_LABEL' && c.level === 'warning')).toBe(true)

    const r = generateProject(cfg, v203)
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields[0]).toBe('led_run')
    expectValidUniqueIdents(fields)
  })

  it('重复标签 ch5xx 自动去重', () => {
    const cfg = ch5xxConfig(ch582, {
      pins: [
        pin('PB4', 'OUTPUT', { label: 'led-run' }),
        pin('PB5', 'OUTPUT', { label: 'LED_RUN' }),
      ],
    })
    const r = generateProject(cfg, ch582)
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields[0]).toBe('led_run')
    expectValidUniqueIdents(fields)
  })

  it('标签与另一引脚默认名碰撞也能检出并去重', () => {
    const cfg = ch32Config({
      pins: [pin('PA0', 'OUTPUT', { label: 'PA1' }), pin('PA1', 'OUTPUT')],
    })
    const out = checkConflicts(cfg, v203)
    expect(out.some((c) => c.code === 'DUPLICATE_LABEL' && c.level === 'warning')).toBe(true)

    const r = generateProject(cfg, v203)
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toHaveLength(2)
    expectValidUniqueIdents(fields)
  })

  it('关键字转义后同名仍去重', () => {
    const r = generateProject(
      ch32Config({
        pins: [
          pin('PA0', 'OUTPUT', { label: 'type' }),
          pin('PA1', 'OUTPUT', { label: 'type_' }),
        ],
      }),
      v203,
    )
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/pins.rs'))
    expect(fields).toHaveLength(2)
    expectValidUniqueIdents(fields)
  })

  it('EXTI 字段同样应用空回退 / 关键字 / 去重', () => {
    const r = generateProject(
      ch32Config({
        pins: [
          pin('PA0', 'INPUT', { label: '状态灯', params: { exti: { enabled: true, edge: 'RISING' } } }),
          pin('PA1', 'INPUT', { label: 'type', params: { exti: { enabled: true, edge: 'RISING' } } }),
        ],
      }),
      v203,
    )
    expect(r.errors).toEqual([])
    const fields = pubFields(contentOf(r, 'src/generated/exti.rs'))
    expect(fields[0]).toBe('pa0')
    expectValidUniqueIdents(fields)
  })
})

describe('Cargo 包名', () => {
  it.each(['build', 'deps', 'examples', 'incremental'])('避开 Cargo 保留目录 %s', name => {
    expect(sanitizePackageName(name)).toBe(`app-${name}`)
  })

  it.each(['状态灯工程', '!!!', '', '2fast', 'GitDep 项目!', 'my_app', 'type'])(
    'sanitizePackageName(%j) 得到 Cargo 合法包名',
    (name) => {
      const s = sanitizePackageName(name)
      expect(s.length).toBeGreaterThan(0)
      expect(s).toMatch(/^[a-z_][a-z0-9_-]*$/)
      expect(/^[0-9-]/.test(s)).toBe(false)
    },
  )

  it('两后端 Cargo.toml 包名一致回退', () => {
    const c32 = generateProject(ch32Config({ projectName: '状态灯工程' }), v203)
    const c5 = generateProject(ch5xxConfig(ch582, { projectName: '状态灯工程' }), ch582)
    expect(contentOf(c32, 'Cargo.toml')).toContain('name = "ch32-project"')
    expect(contentOf(c5, 'Cargo.toml')).toContain('name = "ch32-project"')
  })
})
