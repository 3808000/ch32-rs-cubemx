// mco.rs 渲染（M21）：RCC 时钟输出（MCO）的驱动类型别名与初始化函数。
// 数据来源：peripherals.json 的 onChip 条目 driver='mco'（引脚/源/参数全部来自数据，
// 不按芯片名分支）；取值与校验见 model/peripherals/mco.ts（mcoIssues 为冲突阶段单一来源）。
//
// HAL 依据（reference/ch32-hal @ a0863eb，src/rcc/mco.rs:92-113）：
//   Mco::new(pin, McoSource) 写 RCC_CFGR0.MCO，并把引脚配成 AF 推挽 Speed::High；
//   不改变时钟树，因此必须在 rcc::init 之后调用（本模块由 generated::init 统一调用）。
//   McoSource 在 HAL 中既可能是 PAC 枚举（ch32_mco_enum）也可能是本地枚举，
//   两种情况下都由 src/rcc/mod.rs 以 hal::rcc::McoSource 暴露，生成代码只用这个别名。
import type { DeviceData, ProjectConfig } from '@/model/types'
import { enabledMcoIds, formatMcoMhz, resolveMco } from '@/model/peripherals/mco'
import type { PeriModule } from './derive'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { periType, typeNameOf } from './util'

interface McoInstance {
  id: string
  typeName: string
  initFn: string
  fieldName: string
  pin: string
  pinType: string
  source: string
  /** 注释里的输出描述（如 '8MHz' / '无输出'） */
  output: string
}

/// 生成 mco.rs 的实例投影：只接收可生成实例（源已声明/可用且引脚已分配；
/// 其余配置问题由 mcoIssues 在冲突阶段拦截，绝不输出无效的 McoSource 变体）。
function mcoInstances(config: ProjectConfig, data: DeviceData): McoInstance[] {
  const out: McoInstance[] = []
  for (const id of enabledMcoIds(config, data)) {
    const resolved = resolveMco(config, data, id)
    if (!resolved || !resolved.available || !resolved.pin) continue
    const lower = id.toLowerCase()
    out.push({
      id,
      typeName: typeNameOf(id),
      initFn: `init_${lower}`,
      fieldName: lower,
      pin: resolved.pin,
      pinType: periType(resolved.pin),
      source: resolved.source,
      output: resolved.outputMhz === null ? '无输出' : formatMcoMhz(resolved.outputMhz),
    })
  }
  return out
}

/** src/generated/mco.rs：每个启用的 MCO 实例一个类型别名 + 初始化函数。 */
export function renderMco(config: ProjectConfig, data: DeviceData, base = ''): PeriModule | null {
  const instances = mcoInstances(config, data)
  if (instances.length === 0) return null

  const blocks = instances.map((i) =>
    [
      `/// ${i.id} 时钟输出（MCO，${i.source} → ${i.pin}，${i.output}）`,
      `pub type ${i.typeName} = hal::rcc::Mco<'static>;`,
      '',
      `/// 在 RCC 初始化之后取得 ${i.pin}，把 RCC_CFGR0.MCO 选通为 ${i.source}（${i.output}）。`,
      '/// HAL 内部把引脚配成 AF 推挽 Speed::High（50MHz 档）；丢弃返回值只释放引脚，',
      '/// MCO 寄存器与引脚模式保持不变。',
      `pub fn ${i.initFn}(pin: ${i.pinType}) -> ${i.typeName} {`,
      `    hal::rcc::Mco::new(pin, hal::rcc::McoSource::${i.source})`,
      '}',
    ].join('\n'),
  )

  const content = [
    '// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件',
    '',
    'use ch32_hal as hal;',
    '',
    blocks.join('\n\n'),
    '',
  ].join('\n')

  return {
    file: { path: `${base}src/generated/mco.rs`, content },
    module: 'mco',
    fields: instances.map((i) => ({
      name: i.fieldName,
      type: `mco::${i.typeName}`,
      call: `mco::${i.initFn}(p.${i.pin})`,
    })),
    irqs: [],
  }
}

/**
 * ch32-hal 的 MCO 生成插件：固定顺序插在片内外设组（IWDG 之后由注册表决定）。
 * enabled 门控 clock 勾选（不生成 clock.rs 就没有正确的源时钟）。未勾选时的阻断由生成入口
 * 的 clockOutputSelectionErrors 统一给出（按 driver 判定 pwm/mco，TARGET_FEATURE_UNSUPPORTED），
 * 插件内不再重复报；源不可用/超名义上限/缺引脚由 mcoIssues 在冲突阶段单一报错。
 */
export const MCO_PLUGIN: PeripheralCodegenPlugin = {
  enabled: (ctx) => ctx.selection.clock,
  render: (ctx) => contributePeripheralModule(renderMco(ctx.config, ctx.data, ctx.base)),
}
