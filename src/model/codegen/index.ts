// 代码生成入口：generateProject(config, data, selection?) → CodegenResult。
// 契约：有 error 级冲突或生成期错误时返回 { files: [], errors }，阻止导出。
// 本文件只做编排；渲染细节见同目录 clock/pins/exti/usart/spi/i2c/adc/irq（生成区）、
// cargo/readme（单核骨架）、core（mod.rs 聚合 + irq::init 调用）、workspace（双核）、cubefile（配置回读）。
// 所有 HAL 签名均核对过 docs/HAL_API_NOTES.md 与 reference/ch32-hal 源码（rev a0863eb…）。
import type { CodegenResult, CodegenSelection, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'
import { prepareGenerationPlan } from './generationPlan'
import { renderSkeletonFiles } from './cargo'
import { renderCoreGenerated } from './core'
import { renderCubeFile } from './cubefile'
import { renderReadme } from './readme'
import { renderHtmlReport } from './htmlReport'
import { generateDualCoreProject } from './workspace'
import { generateCh5xxProject } from './ch5xx'
import { render } from './render'
import { withFileGroups } from './fileGroup'
import * as T from './templates'

export { sanitizePackageName } from './util'
export { classifyFileGroup, withFileGroups } from './fileGroup'
export {
  MANIFEST_PATH,
  hashContent,
  configHash,
  buildManifest,
  serializeManifest,
  parseManifest,
} from './manifest'
export type { CodegenResult, CodegenSelection, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'
export { resolveHalBackend } from '@/model/halBackend'

export function generateProject(
  config: ProjectConfig,
  data: DeviceData,
  selection?: Partial<CodegenSelection>,
): CodegenResult {
  // 共享生成前诊断/计划：与 preflight 同源，数据驱动后端分流（ch32-hal / ch5xx-hal / 其它诚实阻止）
  const plan = prepareGenerationPlan(config, data, selection)
  if (!plan.supported) return { files: [], errors: plan.errors }
  if (plan.backend === 'ch5xx-hal') {
    return generateCh5xxProject(config, data, plan.selection, plan)
  }

  const { selection: sel, errors, usages, embassy, debugPrint } = plan
  if (errors.length > 0) return { files: [], errors }

  // 4. 双核芯片（ChipData.cores）→ workspace；单核芯片保持原有输出
  if ((data.chip.cores?.length ?? 0) > 0) {
    return generateDualCoreProject(config, data, sel, usages, embassy, debugPrint)
  }

  const files: GeneratedFile[] = []

  // ---------- 骨架文件（selection.projectSkeleton / src/generated/*） ----------
  files.push(...renderSkeletonFiles(config, data, sel, embassy))
  files.push(...renderCoreGenerated(config, data, sel, usages, embassy))

  // ---------- main.rs（始终生成，用户区） ----------
  files.push({
    path: 'src/main.rs',
    content: render(T.MAIN_TPL, {
      embassy,
      debugPrint,
      clockUsed: sel.clock,
    }),
  })

  // ---------- cube.json（始终生成，配置回读） ----------
  files.push(renderCubeFile(config))

  // ---------- README ----------
  if (sel.readme) files.push(renderReadme(config, data, sel, embassy, files))

  // ---------- HTML 单文件报告（M6，generated 组：随重新生成更新） ----------
  if (sel.htmlReport) files.push(renderHtmlReport(config, data, sel, files, embassy))

  return { files: withFileGroups(files), errors: [] }
}
