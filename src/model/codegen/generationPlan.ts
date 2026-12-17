// 生成前共享诊断/计划（M21.2）：generateProject 与 preflight 共用的唯一诊断来源。
// 只做纯计算（不渲染模板/不写文件），按生效 HAL 后端产出阻断错误、警告、时钟节点问题与生成所需派生数据。
import type { ClockIssue, CodegenSelection, Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { DEFAULT_SELECTION } from '@/model/types'
import { defaultClock, mergeClockConfig, clockExportIssue, validateClock } from '@/model/clock'
import { checkConflicts } from '@/model/conflicts'
import { projectShapeError } from '@/model/projectValidation'
import { resolveHalBackend } from '@/model/halBackend'
import { derivePeripheralUsage, type PeripheralUsage } from '@/model/peripherals'
import { asyncGenerationErrors } from './derive'
import { clockOutputSelectionErrors, peripheralClockErrors } from './clockValidation'
import { collectPeripheralDiagnostics, type PeripheralCodegenContext, type PeripheralCodegenPlugin } from './peripheralPlugins'
import { CH32_PERIPHERAL_PLUGINS } from './ch32PeripheralPlugins'
import { CH5XX_PERIPHERAL_PLUGINS, createCh5xxBlePlugin } from './ch5xx/plugins'
import { featureWarnings, gpioOpenDrainErrors, resolveClock, type ClockPlan } from './ch5xx/derive'
import { planBle } from './ch5xx/ble'

interface GenerationPlanBase {
  backend: string
  selection: CodegenSelection
  supported: boolean
  /** 与 generateProject 阻断导出的 errors 完全同源、同顺序 */
  errors: Conflict[]
  /** 配置冲突层的非阻断警告（保留 preflight 既有 warning 定位） */
  conflictWarnings: Conflict[]
  /** 后端特性警告（如 ch5xx debugPrint 忽略提示） */
  featureWarnings: Conflict[]
  /** 时钟树逐节点问题（保留 preflight 的 node 定位） */
  clockIssues: ClockIssue[]
  usages: PeripheralUsage[]
}

export interface Ch32GenerationPlan extends GenerationPlanBase {
  backend: 'ch32-hal'
  supported: true
  embassy: boolean
  debugPrint: boolean
}

export interface Ch5xxGenerationPlan extends GenerationPlanBase {
  backend: 'ch5xx-hal'
  supported: true
  embassy: boolean
  ble: boolean
  clockUsed: boolean
  context: PeripheralCodegenContext
  blePlugin: PeripheralCodegenPlugin
  clockPlan: ClockPlan & { clock32k: 'lse' | 'lsi' }
}

export interface UnsupportedGenerationPlan extends GenerationPlanBase {
  supported: false
}

export type GenerationPlan = Ch32GenerationPlan | Ch5xxGenerationPlan | UnsupportedGenerationPlan

function clockIssuesOf(config: ProjectConfig, data: DeviceData): ClockIssue[] {
  return validateClock(data.clock, config.clock ?? defaultClock(data.clock))
}

function invalidPlan(selection: CodegenSelection, error: Conflict): UnsupportedGenerationPlan {
  return {
    backend: 'invalid',
    selection,
    supported: false,
    errors: [error],
    conflictWarnings: [],
    featureWarnings: [],
    clockIssues: [],
    usages: [],
  }
}

function prepareCh32GenerationPlan(
  config: ProjectConfig,
  data: DeviceData,
  selection: CodegenSelection,
): Ch32GenerationPlan {
  const usages = derivePeripheralUsage(config, data)
  const embassy = config.features?.embassy ?? false
  const context: PeripheralCodegenContext = { config, data, selection, usages, embassy, base: '' }
  const conflicts = checkConflicts(config, data, config.unlockedPins ?? [])
  const errors = conflicts.filter((c) => c.level === 'error')

  // 缺引脚诊断走插件 validate（不因 selection 关闭）；异步 DMA/IRQ/容量全局检查保持原始排列
  errors.push(...collectPeripheralDiagnostics(CH32_PERIPHERAL_PLUGINS, context))
  errors.push(...asyncGenerationErrors(usages, embassy, data))
  if (selection.clock) {
    errors.push(...peripheralClockErrors(config, data, usages, 'ch32-hal'))
    const clock = mergeClockConfig(data.clock, config.clock)
    const dispSrc = data.clock.sources.find((s) => s.id === clock.source && s.displayOnly)
    if (dispSrc) {
      errors.push({
        code: 'CLOCK_DISPLAY_ONLY_SOURCE',
        level: 'error',
        message: `${dispSrc.label} 为仅显示时钟源（RM 低频域，不生成），请改选 HSI/HSE/PLL`,
      })
    }
    const issue = clockExportIssue(data.clock, clock, 'ch32-hal')
    if (issue) errors.push({ code: 'CLOCK_PRESET_UNAVAILABLE', level: issue.level, message: issue.message })
  } else {
    errors.push(...clockOutputSelectionErrors(data, usages))
  }

  return {
    backend: 'ch32-hal',
    selection,
    supported: true,
    embassy,
    debugPrint: config.features?.debugPrint ?? false,
    errors,
    conflictWarnings: conflicts.filter((c) => c.level === 'warning'),
    featureWarnings: [],
    clockIssues: clockIssuesOf(config, data),
    usages,
  }
}

function prepareCh5xxGenerationPlan(
  config: ProjectConfig,
  data: DeviceData,
  selection: CodegenSelection,
): Ch5xxGenerationPlan {
  const ble = config.features?.ble ?? false
  // BLE 档是 busy-poll 运行时：不用 embassy executor/Timer，也不启用 hal 的 embassy/time-driver feature。
  const embassy = (config.features?.embassy ?? false) && !ble
  const clockUsed = selection.clock || ble
  const clock32k = config.ble?.clock32k ?? 'lse'
  const conflicts = checkConflicts(config, data, config.unlockedPins ?? [])
  // IRQ 名未知不阻断（ch5xx 不生成中断代码）
  const errors = conflicts.filter((c) => c.level === 'error' && c.code !== 'IRQ_UNKNOWN')

  // ch5xx-hal build.rs 硬读兄弟目录 ../ch5xx-data/data；仅支持 vendor 模式
  if (!selection.vendorHal) {
    errors.push({
      code: 'TARGET_FEATURE_UNSUPPORTED',
      level: 'error',
      message:
        'ch5xx-hal 后端仅支持 vendor 模式：HAL build.rs 依赖兄弟目录 ch5xx-data，git 依赖 checkout 缺该数据无法编译；请开启「内嵌 vendor HAL」',
    })
  }

  const usages = derivePeripheralUsage(config, data)
  const context: PeripheralCodegenContext = { config, data, selection, usages, embassy, base: '' }
  errors.push(...gpioOpenDrainErrors(config, data))
  errors.push(...collectPeripheralDiagnostics(CH5XX_PERIPHERAL_PLUGINS, context))
  errors.push(...peripheralClockErrors(config, data, usages, 'ch5xx-hal'))
  // BLE 计划在入口按当前导出算一次（关闭时传 null），validate/render 共用同一结果。
  const blePlugin = createCh5xxBlePlugin(ble ? planBle(config) : null)
  // 只去掉插件与配置层重复报告的 BLE 问题，保留同层的独立诊断。
  for (const problem of collectPeripheralDiagnostics([blePlugin], context)) {
    if (!errors.some(c => c.code === problem.code)) errors.push(problem)
  }
  const clockPlan = { ...resolveClock(config, data), clock32k }
  if (clockUsed && clockPlan.error) errors.push(clockPlan.error)

  return {
    backend: 'ch5xx-hal',
    selection,
    supported: true,
    embassy,
    ble,
    clockUsed,
    context,
    blePlugin,
    clockPlan,
    errors,
    conflictWarnings: conflicts.filter((c) => c.level === 'warning'),
    featureWarnings: featureWarnings(config, { usages }),
    clockIssues: clockIssuesOf(config, data),
    usages,
  }
}

export function prepareGenerationPlan(
  config: ProjectConfig,
  data: DeviceData,
  selection?: Partial<CodegenSelection>,
): GenerationPlan {
  const sel: CodegenSelection = { ...DEFAULT_SELECTION, ...(selection ?? {}) }
  const shapeError = projectShapeError(config)
  if (shapeError) return invalidPlan(sel, shapeError)
  const backend = resolveHalBackend(config, data)
  if (backend === 'ch5xx-hal') return prepareCh5xxGenerationPlan(config, data, sel)
  if (backend !== 'ch32-hal') {
    return {
      ...invalidPlan(sel, {
        code: 'TARGET_FEATURE_UNSUPPORTED',
        level: 'error',
        message: `该芯片使用 ${backend} 后端，当前代码生成仅支持 ch32-hal / ch5xx-hal`,
      }),
      backend,
    }
  }
  return prepareCh32GenerationPlan(config, data, sel)
}
