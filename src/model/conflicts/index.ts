// 冲突检查：提示词 §7 全部规则。纯函数，无芯片名分支。
// checkConflicts(config, deviceData, unlocked?) → Conflict[]
// 规则按家族拆分到 ./rules/*；本文件只保留规则注册表与对外 API。
import type { Conflict, DeviceData, ProjectConfig } from '@/model/types'
import type { ConflictContext, ConflictRule } from './rules/context'
import { runPinRules } from './rules/pinRules'
import { labelToIdent } from '@/model/naming'
import { runReservedRules } from './rules/reservedRules'
import { runExtiRules } from './rules/extiRules'
import { runClockRules } from './rules/clockRules'
import { runPeripheralRules } from './rules/peripheralRules'
import { runDmaRules } from './rules/dmaRules'
import { runInterruptRules } from './rules/interruptRules'
import { runDeviceRules } from './rules/deviceRules'
import { runBleRules } from './rules/bleRules'
import { derivePeripheralUsage } from '@/model/peripherals'
import { projectShapeError } from '@/model/projectValidation'
import { pwmIssues } from '@/model/peripherals/pwm'
import { mcoIssues } from '@/model/peripherals/mco'

export { labelToIdent }

/** 规则注册表：按固定顺序执行，保证冲突输出顺序稳定（引脚 → 保留 → EXTI → 时钟 → 外设 → DMA → 中断 → 芯片 → BLE）。 */
const RULES: ConflictRule[] = [
  runPinRules,
  runReservedRules,
  runExtiRules,
  runClockRules,
  runPeripheralRules,
  ({ config, data, push }) => {
    pwmIssues(config, data).forEach(push)
    mcoIssues(config, data).forEach(push)
  },
  runDmaRules,
  runInterruptRules,
  runDeviceRules,
  runBleRules,
]

export function checkConflicts(config: ProjectConfig, data: DeviceData, unlocked: string[] = []): Conflict[] {
  const shapeError = projectShapeError(config)
  if (shapeError) return [shapeError]
  const out: Conflict[] = []
  const ctx: ConflictContext = {
    config,
    data,
    usages: derivePeripheralUsage(config, data),
    pins: config.pins ?? [],
    pinByName: new Map(data.chip.pins.map((p) => [p.name, p])),
    peripherals: config.peripherals ?? {},
    unlocked,
    push: (c) => out.push(c),
  }
  for (const rule of RULES) rule(ctx)
  return out
}
