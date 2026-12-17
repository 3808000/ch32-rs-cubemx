import type { PeripheralUsage } from '@/model/peripherals'
import type { CodegenSelection, Conflict, DeviceData, GeneratedFile, ProjectConfig } from '@/model/types'

export interface PeripheralCodegenContext {
  config: ProjectConfig
  data: DeviceData
  selection: CodegenSelection
  usages: PeripheralUsage[]
  embassy: boolean
  base: string
}

export interface GeneratedPeripheralField {
  name: string
  type: string
  call: string
}

export interface PeripheralIrqBinding {
  irq: string
  handler: string
}

export interface PeripheralContribution {
  files: GeneratedFile[]
  modules: string[]
  fields?: GeneratedPeripheralField[]
  irqs?: PeripheralIrqBinding[]
  /** 非阻断提示。阻断导出的错误由插件 validate 返回。 */
  diagnostics?: { level: 'warning'; message: string }[]
}

export interface PeripheralCodegenPlugin {
  enabled: (context: PeripheralCodegenContext) => boolean
  validate?: (context: PeripheralCodegenContext) => Conflict[]
  render: (context: PeripheralCodegenContext) => PeripheralContribution | null
}

/** 校验工程配置，导出范围的选择只影响渲染。 */
export function collectPeripheralDiagnostics(
  plugins: readonly PeripheralCodegenPlugin[],
  context: PeripheralCodegenContext,
): Conflict[] {
  return plugins.flatMap((plugin) => plugin.validate?.(context) ?? [])
}

/** 按后端注册顺序收集生成区的文件、聚合字段和诊断。 */
export function renderPeripheralPlugins(
  plugins: readonly PeripheralCodegenPlugin[],
  context: PeripheralCodegenContext,
): Required<PeripheralContribution> {
  const output: Required<PeripheralContribution> = { files: [], modules: [], fields: [], irqs: [], diagnostics: [] }
  for (const plugin of plugins) {
    if (!plugin.enabled(context)) continue
    const contribution = plugin.render(context)
    if (!contribution) continue
    output.files.push(...contribution.files)
    output.modules.push(...contribution.modules)
    if (contribution.fields) output.fields.push(...contribution.fields)
    if (contribution.irqs) output.irqs.push(...contribution.irqs)
    if (contribution.diagnostics) output.diagnostics.push(...contribution.diagnostics)
  }
  return output
}

export function contributePeripheralModule(
  peripheral: {
    file: GeneratedFile
    module: string
    fields: GeneratedPeripheralField[]
    irqs?: PeripheralIrqBinding[]
  } | null,
): PeripheralContribution | null {
  if (!peripheral) return null
  return {
    files: [peripheral.file],
    modules: [peripheral.module],
    fields: peripheral.fields,
    irqs: peripheral.irqs,
  }
}
