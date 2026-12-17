// 生成区聚合：src/generated/mod.rs（模块声明 + Generated 字段 + init）。
import type { CodegenSelection, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'
import type { GeneratedPeripheralField } from '../peripheralPlugins'
import type { ModField } from './derive'
import { gpioCount, gpioPins } from './derive'
import { render } from '../render'
import * as T from './templates'

export function renderCoreGenerated(
  config: ProjectConfig,
  data: DeviceData,
  sel: CodegenSelection,
  modules: string[],
  peripheralFields: GeneratedPeripheralField[],
): GeneratedFile {
  const fields: ModField[] = []

  if (sel.pins) {
    const hasGpio = gpioCount(config, data) > 0
    const args = gpioPins(config, data)
      .map((a) => `p.${a.pin}`)
      .join(', ')
    fields.push({
      name: 'pins',
      type: hasGpio ? "pins::Pins<'static>" : 'pins::Pins',
      call: `pins::init(${args})`,
    })
  }
  // 插件字段已是公共 name/type/call；仅在 EJS 数据创建处映射为模板的 name/type/init
  for (const f of peripheralFields) fields.push(f)

  const console = config.features?.ble ? data.peripherals.ble?.console : undefined
  if (console) {
    fields.push({
      name: 'ble_console',
      type: 'board::Console',
      call: `board::console(p.${console.peripheral}, p.${console.pin})`,
    })
  }

  return {
    path: 'src/generated/mod.rs',
    content: render(T.MOD_RS_TPL, {
      modules,
      fields: fields.map((f) => ({ name: f.name, type: f.type, init: f.call })),
    }),
  }
}