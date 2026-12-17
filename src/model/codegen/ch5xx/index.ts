// ch5xx-hal 后端入口（M17/M20.2）：CH58x 系（CH582M 默认）独立代码生成管线。
// 契约见 docs/CH5XX_BACKEND_CONTRACT.md（D1/D2/D4/D5/D6）；HAL 签名核对 reference/ch5xx-hal @ 875651b6
// （rcc.rs / gpio.rs / uart.rs / spi.rs / i2c.rs / adc.rs / time.rs / embassy/mod.rs）。
//
// 管线要点（有意为之）：
// - 骨架含 build.rs（-Tlink.x）与 .cargo [unstable] build-std=["core"]；三档 Cargo feature 矩阵；
// - 外设 API 换成 ch5xx-hal（Peri 句柄、UART rx/tx 顺序、SPI 全双工、I2C 无上拉、ADC 通道=GPIO 单例）；
// - BLE 使用 wchble 和 Trouble 的协作式轮询入口；
// - 生成期校验补齐 HAL 会返回 Err 的档（D5 五类 code）。
// M20.2：USART/SPI/I2C/ADC 与 BLE 接入统一外设插件边界；诊断仍按原阶段排列
// （GPIO 开漏 → USART/SPI/I2C → 外设时钟 → BLE 能力/计划 → 系统时钟）。
import type { CodegenResult, CodegenSelection, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'
import { renderCubeFile } from '../cubefile'
import { withFileGroups } from '../fileGroup'
import { render } from '../render'
import { renderPeripheralPlugins } from '../peripheralPlugins'
import { prepareGenerationPlan, type Ch5xxGenerationPlan } from '../generationPlan'
import * as T from './templates'
import { renderSkeletonFiles, type Ch5xxTier } from './cargo'
import { renderClock } from './clock'
import { renderPins } from './pins'
import { renderCoreGenerated } from './core'
import { renderCh5xxHtmlReport, renderReadme } from './readme'
import { CH5XX_PERIPHERAL_PLUGINS } from './plugins'

export { CH5XX_HAL_GIT, CH5XX_HAL_REV } from './halRev'

export function generateCh5xxProject(
  config: ProjectConfig,
  data: DeviceData,
  sel: CodegenSelection,
  prepared?: Ch5xxGenerationPlan,
): CodegenResult {
  // 共享生成前诊断/计划：与 preflight 同源（阻断错误、警告与 BLE/时钟计划均只算一次）
  const plan = prepared ?? prepareGenerationPlan({ ...config, halBackend: 'ch5xx-hal' }, data, sel)
  if (!plan.supported || plan.backend !== 'ch5xx-hal') return { files: [], errors: plan.errors }
  const { selection, errors, embassy, ble, clockUsed, context, blePlugin, clockPlan } = plan
  const tier: Ch5xxTier = embassy ? 'embassy' : 'blocking'
  if (errors.length > 0) return { files: [], errors }

  // 4. 插件渲染（仅 enabled，顺序 USART → SPI → I2C → ADC → BLE）；BLE notes 转统一 warning 诊断。
  const rendered = renderPeripheralPlugins([...CH5XX_PERIPHERAL_PLUGINS, blePlugin], context)
  const warnings = plan.featureWarnings.map((w) => w.message)
  warnings.push(...rendered.diagnostics.map((d) => d.message))
  const files: GeneratedFile[] = []
  const modules: string[] = []

  // 5. 骨架（Cargo/rust-toolchain/.cargo/build.rs/.gitignore + 可选 .vscode）
  files.push(...renderSkeletonFiles(config, data, selection, tier, ble))

  // 6. 生成区
  if (clockUsed) {
    files.push(renderClock(clockPlan))
    modules.push('clock')
  }
  if (selection.pins) {
    files.push(renderPins(config, data))
    modules.push('pins')
  }
  files.push(...rendered.files)
  modules.push(...rendered.modules)

  files.push(renderCoreGenerated(config, data, selection, modules, rendered.fields))

  // 7. main.rs（用户区，始终生成）
  files.push({
    path: 'src/main.rs',
    content: render(T.MAIN_RS_TPL, {
      embassy,
      clockUsed,
      ble,
    }),
  })

  // 8. cube.json（配置回读；halBackend/ble 字段随 config 原样序列化）
  files.push(renderCubeFile(config))

  // 9. README / HTML 报告
  if (selection.readme) files.push(renderReadme(config, data, selection, embassy, files, warnings, ble))
  if (selection.htmlReport) files.push(renderCh5xxHtmlReport(config, data, selection, files, embassy))

  return { files: withFileGroups(files), errors: [] }
}
