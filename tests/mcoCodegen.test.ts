// M21：MCO 生成插件（src/generated/mco.rs）单元测试。
// 期望片段与 V203 cargo probe（ch32-hal a0863eb，riscv32imac）逐字核对后锁定：
//   hal::rcc::Mco::new(pin, hal::rcc::McoSource::{HSI,SYSCLK}) 均可编译链接。
import { describe, expect, it } from 'vitest'
import { generateProject } from '@/model/codegen'
import { renderClock } from '@/model/codegen/clock'
import { MCO_PLUGIN, renderMco } from '@/model/codegen/mco'
import { renderPeripheralPlugins } from '@/model/codegen/peripheralPlugins'
import { defaultClock, presetToConfig } from '@/model/clock'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { DEFAULT_SELECTION } from '@/model/types'
import { preflight } from '@/model/preflight'
import type { CodegenSelection, ClockConfig, PinAssignment, ProjectConfig } from '@/model/types'

const V203 = 'CH32V203C8T6'
const data = getDeviceData(V203)
const mcoPin: PinAssignment = { pin: 'PA8', mode: 'AF', function: 'RCC_MCO', remap: 0, params: {} }

function clockOf(presetId: string): ClockConfig {
  const preset = data.clock.presets.find((p) => p.id === presetId)!
  return presetToConfig(data.clock, preset, defaultClock(data.clock))
}

const sysclk48: ClockConfig = {
  source: 'PLL',
  pllSource: 'HSI',
  pll: { prediv: 1, mul: 6 },
  ahb: 1,
  apb1: 1,
  apb2: 1,
}

function configOf(overrides: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip: V203,
    projectName: 'mco-codegen',
    pins: [mcoPin],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: false },
    hal: { rev: '' },
    ...overrides,
  }
}

/** HSI 8MHz 的 mco.rs 全文（与 cargo probe 编译的字节一致）。 */
const HSI_RS = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件

use ch32_hal as hal;

/// RCC 时钟输出（MCO，HSI → PA8，8MHz）
pub type Rcc = hal::rcc::Mco<'static>;

/// 在 RCC 初始化之后取得 PA8，把 RCC_CFGR0.MCO 选通为 HSI（8MHz）。
/// HAL 内部把引脚配成 AF 推挽 Speed::High（50MHz 档）；丢弃返回值只释放引脚，
/// MCO 寄存器与引脚模式保持不变。
pub fn init_rcc(pin: hal::Peri<'static, hal::peripherals::PA8>) -> Rcc {
    hal::rcc::Mco::new(pin, hal::rcc::McoSource::HSI)
}
`

const ctxOf = (config: ProjectConfig, selection: Partial<CodegenSelection> = {}) => ({
  config,
  data,
  selection: { ...DEFAULT_SELECTION, ...selection },
  usages: derivePeripheralUsage(config, data),
  embassy: false,
  base: '',
})

describe('MCO 生成插件', () => {
  it('未启用时不产出文件；启用后产出 mco.rs + mod.rs 字段', () => {
    const idle = configOf({ pins: [], peripherals: {} })
    expect(renderMco(idle, data)).toBeNull()
    expect(renderPeripheralPlugins([MCO_PLUGIN], ctxOf(idle)).files).toEqual([])

    const out = renderMco(configOf({ peripherals: { RCC: { enabled: true, params: { source: 'HSI' } } } }), data)
    expect(out).toMatchObject({
      file: { path: 'src/generated/mco.rs', content: HSI_RS },
      module: 'mco',
      fields: [{ name: 'rcc', type: 'mco::Rcc', call: 'mco::init_rcc(p.PA8)' }],
      irqs: [],
    })
  })

  it('只分配 AF 引脚（不写 peripherals 状态）同样生成，源取数据缺省 HSI', () => {
    const config = configOf({ clock: defaultClock(data.clock) })
    expect(renderMco(config, data)?.file.content).toBe(HSI_RS)
  })

  it('SYSCLK 48MHz 用 McoSource::SYSCLK，注释带实际频率', () => {
    const config = configOf({
      clock: sysclk48,
      peripherals: { RCC: { enabled: true, params: { source: 'SYSCLK' } } },
    })
    const source = renderMco(config, data)?.file.content ?? ''
    expect(source).toContain('hal::rcc::McoSource::SYSCLK')
    expect(source).toContain('MCO，SYSCLK → PA8，48MHz')
  })

  it('存在配置问题（超名义上限）时不产出文件（导出已被 mcoIssues 拦截）', () => {
    const config = configOf({
      clock: clockOf('144MHZ_HSI'),
      peripherals: { RCC: { enabled: true, params: { source: 'SYSCLK' } } },
    })
    expect(renderMco(config, data)).toBeNull()
  })

  it('未勾选 clock.rs 时不生成（MCO 输出频率依赖时钟配置）', () => {
    const config = configOf({ peripherals: { RCC: { enabled: true, params: { source: 'HSI' } } } })
    expect(renderPeripheralPlugins([MCO_PLUGIN], ctxOf(config, { clock: false })).files).toEqual([])
    expect(renderPeripheralPlugins([MCO_PLUGIN], ctxOf(config)).files).toHaveLength(1)
  })

  it('clock 未勾选时阻断导出，报一次 TARGET_FEATURE_UNSUPPORTED（避免预览频率与运行值偏差）', () => {
    const config = configOf({
      clock: sysclk48,
      peripherals: { RCC: { enabled: true, params: { source: 'SYSCLK' } } },
    })
    const result = generateProject(config, data, { clock: false })
    expect(result.files).toEqual([])
    // 生成入口的 clockOutputSelectionErrors 按 driver 判定（pwm/mco），插件不重复报。
    const gate = result.errors.filter((error) => error.code === 'TARGET_FEATURE_UNSUPPORTED')
    expect(gate).toHaveLength(1)
    expect(gate[0]).toMatchObject({ level: 'error', peripheral: 'RCC' })
    // 勾选 clock 时不存在该门禁错误（生成器内的约束，不靠通用界面条件）
    expect(generateProject(config, data).errors.some((error) => error.code === 'TARGET_FEATURE_UNSUPPORTED')).toBe(false)
  })

  it('默认配置按 HAL init 事实选中 HSI 且不禁用 HSI（MCO=HSI 恒可用）', () => {
    const defaultClockConfig = defaultClock(data.clock)
    expect(defaultClockConfig.source).toBe('HSI')
    const clockRs = renderClock(configOf({ clock: defaultClockConfig }), data).content
    // HAL rcc/v3.rs：Config 无关闭 HSI 的字段（注释「won't close hsi」），init 只等 HSIRDY；
    // 生成代码只把 SW 指向 HSI，不需要也不存在“打开 HSI”的额外步骤。
    expect(clockRs).toContain('cfg.sys = hal::pac::rcc::vals::Sw::HSI;')
    expect(clockRs).not.toMatch(/hsion|hsi\s*=/)
    const source = renderMco(configOf({ clock: defaultClockConfig }), data)?.file.content ?? ''
    expect(source).toContain('McoSource::HSI')
  })
})

describe('MCO 导出接线（真实注册表）', () => {
  it('生成的工程含 mco.rs 并在 mod.rs 聚合，无错误', () => {
    const config = configOf({
      clock: defaultClock(data.clock),
      peripherals: { RCC: { enabled: true, params: { source: 'HSI' } } },
    })
    const result = generateProject(config, data)
    expect(result.errors).toEqual([])
    expect(result.files.find((file) => file.path === 'src/generated/mco.rs')?.content).toBe(HSI_RS)
    const mod = result.files.find((file) => file.path === 'src/generated/mod.rs')!.content
    expect(mod).toContain('pub mod mco;')
    expect(mod).toContain('pub rcc: mco::Rcc,')
    expect(mod).toContain('rcc: mco::init_rcc(p.PA8),')
  })

  it('SYSCLK 144MHz 阻止导出且只报一次（mcoIssues 是唯一来源），Preflight 可见', () => {
    const config = configOf({
      clock: clockOf('144MHZ_HSI'),
      peripherals: { RCC: { enabled: true, params: { source: 'SYSCLK' } } },
    })
    const result = generateProject(config, data)
    expect(result.files).toEqual([])
    const mcoErrors = result.errors.filter((error) => error.peripheral === 'RCC')
    expect(mcoErrors).toHaveLength(1)
    expect(mcoErrors[0]).toMatchObject({ code: 'MCO_RATE_EXCEEDED', level: 'error' })

    // Preflight 会跳过 PERIPHERAL_CLOCK_INVALID（认为 validateClock 已覆盖）——MCO 用专用码
    // 才能进 Problems/Preflight，并定位到 Peripherals/RCC。
    const report = preflight(config, data)
    expect(report.errors).toContainEqual(
      expect.objectContaining({
        code: 'MCO_RATE_EXCEEDED',
        target: { view: 'peripherals', peripheral: 'RCC' },
      }),
    )
  })
})