// 单核生成区：src/generated/**（clock/pins/exti/usart/spi/i2c/adc/irq + mod.rs 聚合）。
// base 为目录前缀（单核 ''，双核 'v3f/'）；单核输出与历史逐字节一致。
import type { CodegenSelection, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { gpioArgs, gpioCount } from './derive'
import type { IrqBinding, ModField } from './derive'
import { render } from './render'
import { renderClock } from './clock'
import { renderPins } from './pins'
import { renderExti } from './exti'
import { renderIrq } from './irq'
import { renderPeripheralPlugins } from './peripheralPlugins'
import { CH32_PERIPHERAL_PLUGINS } from './ch32PeripheralPlugins'
import * as T from './templates'

/**
 * 生成一个核的 src/generated/**（clock/pins/exti/usart/spi/i2c/adc/irq + mod.rs）。
 * base 为目录前缀（单核 ''，双核 'v3f/'）。单核输出与历史逐字节一致。
 */
export function renderCoreGenerated(
  config: ProjectConfig,
  data: DeviceData,
  sel: CodegenSelection,
  usages: PeripheralUsage[],
  embassy: boolean,
  base = '',
): GeneratedFile[] {
  const files: GeneratedFile[] = []
  const modules: string[] = []
  const fields: ModField[] = []
  const irqs: IrqBinding[] = []
  const initCalls: string[] = []

  if (sel.clock) {
    files.push(renderClock(config, data, base))
    modules.push('clock')
    if (data.clock.codegen.pacAdcPrescaler) initCalls.push('clock::init_adc_prescaler()')
  }
  let pinsFile: GeneratedFile | null = null
  if (sel.pins) {
    pinsFile = renderPins(config, data, base)
    files.push(pinsFile)
    modules.push('pins')
  }
  let extiMod: { file: GeneratedFile; fields: ModField[] } | null = null
  if (sel.exti) {
    extiMod = renderExti(config, data, base)
    if (extiMod) {
      files.push(extiMod.file)
      modules.push('exti')
    }
  }
  // USART/SPI/I2C/ADC 走固定插件注册表（单核与 v3f 共用）；enabled 按 selection 门控，顺序与历史一致
  const peri = renderPeripheralPlugins(CH32_PERIPHERAL_PLUGINS, { config, data, selection: sel, usages, embassy, base })
  files.push(...peri.files)
  modules.push(...peri.modules)
  fields.push(...peri.fields)
  irqs.push(...peri.irqs)

  // NVIC/PFIC：有启用中断时才生成 irq.rs，并在 mod.rs 的 init 中调用
  // 更新事件必须先完成初始化并清除标志，再启用对应的 PFIC 向量。
  const deferIrq = peri.modules.includes('timer')
  const irqFile = renderIrq(config, data, base)
  if (irqFile) {
    files.push(irqFile)
    modules.push('irq')
    if (!deferIrq) initCalls.push('irq::init()')
  }

  // mod.rs 聚合
  const hasGpio = pinsFile !== null && gpioCount(config, data) > 0
  const modFields: { name: string; type: string }[] = []
  const modInits: { field: string; call: string }[] = []
  if (sel.pins) {
    modFields.push({ name: 'pins', type: hasGpio ? "pins::Pins<'static>" : 'pins::Pins' })
    modInits.push({ field: 'pins', call: `pins::init(${gpioArgs(config, data)})` })
  }
  if (extiMod) {
    modFields.push({ name: 'exti', type: 'exti::Exti' })
    modInits.push({ field: 'exti', call: extiMod.fields[0].call })
  }
  for (const f of fields) {
    modFields.push({ name: f.name, type: f.type })
    modInits.push({ field: f.name, call: f.call })
  }
  files.push({
    path: `${base}src/generated/mod.rs`,
    content: render(T.MOD_TPL, {
      modules,
      irqs,
      fields: modFields,
      inits: modInits,
      calls: initCalls,
      deferIrq,
    }),
  })
  return files
}
