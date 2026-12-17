// 生成前检查（M3.7 / M21.2）：消费与 generateProject 共享的生成前诊断/计划，分级并附带可定位目标。
// target 是视图无关的描述（view/peripheral/pin/node），由页面内面板负责转成 store 导航。
import type { CodegenSelection, Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { prepareGenerationPlan } from '@/model/codegen/generationPlan'

/** 可定位视图（与 controllers/project 的 ViewId 对齐；model 层不直接依赖 controllers）。 */
export type PreflightView = 'pinout' | 'clock' | 'peripherals' | 'project-settings'

/** 问题定位目标：view 必填，其余按问题类型携带。 */
export interface PreflightTarget {
  view: PreflightView
  /** 目标外设实例 id（如 USART1） */
  peripheral?: string
  /** 目标引脚名（如 PD5） */
  pin?: string
  /** 目标时钟树节点 id（如 PLL / AHB / ADC） */
  node?: string
}

export interface PreflightItem {
  /** 冲突规则代码或时钟检查代码（CLOCK_WARNING 等） */
  code: string
  level: 'error' | 'warning'
  message: string
  target: PreflightTarget
}

export interface PreflightReport {
  errors: PreflightItem[]
  warnings: PreflightItem[]
}

/** 冲突 → 定位目标：时钟规则定位 Clock，外设规则定位 Peripherals，引脚规则定位 Pinout。 */
function conflictTarget(c: Conflict): PreflightTarget {
  if (c.peripheral) {
    return { view: 'peripherals', peripheral: c.peripheral, ...(c.pins?.[0] ? { pin: c.pins[0] } : {}) }
  }
  if (c.code === 'PERIPHERAL_CLOCK_INVALID' || c.code === 'CLOCK_PRESET_UNAVAILABLE' || c.code === 'CLOCK_DISPLAY_ONLY_SOURCE')
    return { view: 'clock' }
  if (c.code === 'TARGET_FEATURE_UNSUPPORTED' || c.code === 'SRAM_BUDGET_EXCEEDED' || c.code === 'PROJECT_CONFIG_INVALID')
    return { view: 'project-settings' }
  if (c.code === 'BLE_SYSCLK_UNSUPPORTED') return { view: 'clock', node: 'SYSCLK' }
  if (c.pins?.[0]) return { view: 'pinout', pin: c.pins[0] }
  // DMA 通道冲突无引脚/外设上下文，打开 Peripherals（NVIC/DMA 面板所在视图）
  if (c.code === 'DMA_CHANNEL_CONFLICT') return { view: 'peripherals' }
  return { view: 'pinout' }
}

/**
 * 生成前检查：返回 errors / warnings 分级列表。
 * 与 generateProject 共用 prepareGenerationPlan：同源后端/解锁/缺引脚/clock/DMA/BLE/插件诊断；
 * 不渲染工程文件，仅将共享诊断映射为可定位目标并保留时钟节点与后端特性警告。
 */
export function preflight(
  config: ProjectConfig,
  data: DeviceData,
  selection?: Partial<CodegenSelection>,
): PreflightReport {
  const errors: PreflightItem[] = []
  const warnings: PreflightItem[] = []
  const push = (item: PreflightItem) => (item.level === 'error' ? errors : warnings).push(item)
  const plan = prepareGenerationPlan(config, data, selection)

  for (const c of [...plan.errors, ...plan.conflictWarnings, ...plan.featureWarnings]) {
    // 冲突层时钟错误（无 peripheral）由下方 clockIssues 逐节点重建，保留 node 定位且不重复
    if (c.code === 'PERIPHERAL_CLOCK_INVALID' && !c.peripheral) continue
    push({ code: c.code, level: c.level, message: c.message, target: conflictTarget(c) })
  }
  for (const issue of plan.clockIssues) {
    push({
      code: issue.level === 'error' ? 'PERIPHERAL_CLOCK_INVALID' : 'CLOCK_WARNING',
      level: issue.level,
      message: issue.message,
      target: { view: 'clock', node: issue.node },
    })
  }

  return { errors, warnings }
}

/** 是否存在阻止导出的错误（供 UI 判断按钮状态）。 */
export function preflightBlocked(report: PreflightReport): boolean {
  return report.errors.length > 0
}