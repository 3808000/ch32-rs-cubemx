// 分组 remap 必须同时满足实例表、引脚表、引脚锁定和实例选择。
// per_pin_af 的 AF 号由每个引脚单独决定，实例档位只用于界面预选。
import type { Conflict, DeviceData, ProjectConfig } from '@/model/types'
import { remapValuesFor } from '@/model/device'
import { roleKeysOf, type PeripheralDescriptor } from './descriptor'
import type { PeripheralPinUsage } from './index'

interface RemapResolution {
  pins: PeripheralPinUsage[]
  remap: number
  remapProblems?: Conflict[]
}

export function resolvePeripheralRemap(
  config: ProjectConfig,
  data: DeviceData,
  desc: PeripheralDescriptor,
): RemapResolution {
  const { id, remaps } = desc
  const explicit = config.peripherals?.[id]?.remap
  const pins: PeripheralPinUsage[] = []
  const locks = new Set<number>()
  const perPin = data.chip.remapModel === 'per_pin_af'
  let choices = remaps.slice().sort((a, b) => a.remap - b.remap)

  for (const role of roleKeysOf(desc)) {
    const signal = `${id}_${role.toUpperCase()}`
    const assignment = config.pins?.find(p => p.mode === 'AF' && p.function === signal)
    if (!assignment) continue
    const { pin, remap } = assignment
    pins.push({ role, pin, signal })
    if (remap !== undefined) locks.add(remap)
    const values = remapValuesFor(data, pin, signal)
    choices = choices.filter(row => row.roles[role] === pin && values.includes(row.remap))
  }

  // 保留选中的档位以便用户在面板上纠正错误。错误状态由诊断阻止导出。
  const fallback = explicit ?? choices[0]?.remap ?? remaps[0]?.remap ?? 0
  if (perPin) return { pins, remap: fallback } // 每个 AF 的合法性由 pinRules 独立检查
  const mismatch = (detail: string): RemapResolution => ({
    pins,
    remap: fallback,
    remapProblems: [{
      code: 'REMAP_MISMATCH', level: 'error', peripheral: id,
      pins: pins.map(p => p.pin), message: `${id} ${detail}`,
    }],
  })

  if (pins.length && !choices.length) {
    return mismatch(`各引脚的 remap 档无交集（${pins.map(p => `${p.pin}:${p.signal}`).join('、')}）`)
  }
  if (locks.size > 1) return mismatch(`引脚锁定的 remap 不一致（${[...locks].join('、')}）`)
  const [locked] = locks
  if (locked !== undefined && !choices.some(row => row.remap === locked)) {
    return mismatch(`锁定 remap=${locked} 与引脚组合不兼容`)
  }
  const available = locked === undefined ? choices.map(row => row.remap) : [locked]
  if (explicit !== undefined && !available.includes(explicit)) {
    return mismatch(`选定 remap=${explicit} 与实例描述、引脚组合或锁定档不兼容`)
  }
  return { pins, remap: locked ?? fallback }
}
