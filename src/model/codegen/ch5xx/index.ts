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
import { checkConflicts } from '@/model/conflicts'
import { derivePeripheralUsage } from '@/model/peripherals'
import { renderCubeFile } from '../cubefile'
import { withFileGroups } from '../fileGroup'
import { render } from '../render'
import { peripheralClockErrors } from '../clockValidation'
import { collectPeripheralDiagnostics, renderPeripheralPlugins, type PeripheralCodegenContext } from '../peripheralPlugins'
import * as T from './templates'
import { renderSkeletonFiles, type Ch5xxTier } from './cargo'
import { renderClock } from './clock'
import { renderPins } from './pins'
import { renderCoreGenerated } from './core'
import { renderCh5xxHtmlReport, renderReadme } from './readme'
import { CH5XX_PERIPHERAL_PLUGINS, createCh5xxBlePlugin } from './plugins'
import { planBle } from './ble'
import {
  featureWarnings,
  gpioOpenDrainErrors,
  resolveClock,
} from './derive'

export { CH5XX_HAL_GIT, CH5XX_HAL_REV } from './halRev'

export function generateCh5xxProject(
  config: ProjectConfig,
  data: DeviceData,
  sel: CodegenSelection,
): CodegenResult {
  const ble = config.features?.ble ?? false
  // BLE 档是 busy-poll 运行时：不用 embassy executor/Timer，也不启用 hal 的 embassy/time-driver feature。
  const embassy = (config.features?.embassy ?? false) && !ble
  const tier: Ch5xxTier = embassy ? 'embassy' : 'blocking'
  // 时钟生成被 BLE 强制打开（协议栈需要 PLL 主频 + 32K 低频域）
  const clockUsed = sel.clock || ble
  const clock32k = config.ble?.clock32k ?? 'lse'

  // 1. 配置期冲突（error 阻止导出）；IRQ 名未知不阻断（ch5xx 不生成中断代码）
  const conflicts = checkConflicts(config, data, config.unlockedPins ?? [])
  const errors = conflicts.filter((c) => c.level === 'error' && c.code !== 'IRQ_UNKNOWN')

  // M17 裁决：ch5xx-hal build.rs 硬读兄弟目录 ../ch5xx-data/data，纯 git checkout 缺该数据
  // （S1 实测 panic，docs/m17-shim-notes.md §9）→ ch5xx 档强制 vendor 模式（zip 内嵌 vendor/ch5xx-data）。
  if (!sel.vendorHal) {
    errors.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'error',
      message:
        'ch5xx-hal 后端仅支持 vendor 模式：HAL build.rs 依赖兄弟目录 ch5xx-data，git 依赖 checkout 缺该数据无法编译；请开启「内嵌 vendor HAL」',
    })
  }

  // 2. 生成期错误（D5）：外设诊断由插件 validate 提供，与 selection 无关；
  //    顺序与迁移前一致：GPIO 开漏 → USART/SPI/I2C → 外设时钟 → BLE 能力/计划。
  const usages = derivePeripheralUsage(config, data)
  const context: PeripheralCodegenContext = { config, data, selection: sel, usages, embassy, base: '' }
  errors.push(...gpioOpenDrainErrors(config, data))
  errors.push(...collectPeripheralDiagnostics(CH5XX_PERIPHERAL_PLUGINS, context))
  errors.push(...peripheralClockErrors(config, data, usages, 'ch5xx-hal'))
  // BLE 计划在入口按当前导出算一次（关闭时传 null），validate/render 共用同一结果。
  const blePlugin = createCh5xxBlePlugin(ble ? planBle(config) : null)
  errors.push(...collectPeripheralDiagnostics([blePlugin], context))

  // 3. 时钟：普通与 BLE 入口共用系统时钟配方；BLE 板级初始化启用外部 32K。
  const clockPlan = {
    ...resolveClock(config, data),
    clock32k,
  }
  if (clockUsed && clockPlan.error) errors.push(clockPlan.error)

  if (errors.length > 0) return { files: [], errors }

  // 4. 插件渲染（仅 enabled，顺序 USART → SPI → I2C → ADC → BLE）；BLE notes 转统一 warning 诊断。
  const rendered = renderPeripheralPlugins([...CH5XX_PERIPHERAL_PLUGINS, blePlugin], context)
  const warnings = featureWarnings(config, { usages }).map((w) => w.message)
  warnings.push(...rendered.diagnostics.map((d) => d.message))
  const files: GeneratedFile[] = []
  const modules: string[] = []

  // 5. 骨架（Cargo/rust-toolchain/.cargo/build.rs/.gitignore + 可选 .vscode）
  files.push(...renderSkeletonFiles(config, data, sel, tier, ble))

  // 6. 生成区
  if (clockUsed) {
    files.push(renderClock(clockPlan))
    modules.push('clock')
  }
  if (sel.pins) {
    files.push(renderPins(config, data))
    modules.push('pins')
  }
  files.push(...rendered.files)
  modules.push(...rendered.modules)

  files.push(renderCoreGenerated(config, data, sel, modules, rendered.fields))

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
  if (sel.readme) files.push(renderReadme(config, data, sel, embassy, files, warnings, ble))
  if (sel.htmlReport) files.push(renderCh5xxHtmlReport(config, data, sel, files, embassy))

  return { files: withFileGroups(files), errors: [] }
}