// 外设工作模式（Mode）数据访问：peripherals.json 的 modes[] 由本模块统一解析。
// mode id 存放在 PeripheralState.params.opMode（不是 params.mode）：SPI 已用 params.mode
// 表示 CPOL/CPHA（MODE_0..MODE_3），复用会破坏现有代码生成参数。
// M20.1：自 components/peripherals/modes.ts 移入模型层（同一实现），供统一外设描述消费。
import type { PeripheralMode } from '@/model/types'
import { complementaryChannels, selectedPairs } from './complementaryChannels'

export type { PeripheralMode } from '@/model/types'

/** PeripheralState.params 中保存当前 mode id 的键。 */
export const MODE_PARAM_KEY = 'opMode'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}

function stringList(value: unknown): string[] | undefined {
  if (!Array.isArray(value)) return undefined
  return value.filter((item): item is string => typeof item === 'string')
}

/** 读取实例上的 modes（容忍数据缺省/畸形，保持向后兼容）。 */
export function modesOf(instance: unknown): PeripheralMode[] {
  if (!isRecord(instance)) return []
  const raw = instance.modes
  if (!Array.isArray(raw)) return []
  const out: PeripheralMode[] = []
  for (const item of raw) {
    if (!isRecord(item) || typeof item.id !== 'string' || typeof item.label !== 'string') continue
    const params = stringList(item.params)
    const pins = stringList(item.pins)
    const mode: PeripheralMode = { id: item.id, label: item.label }
    if (params) mode.params = params
    if (pins) mode.pins = pins
    if (item.codegen === false) mode.codegen = false
    out.push(mode)
  }
  return out
}

/** 当前 mode：params.opMode 命中优先，否则回退到第一个 mode。 */
export function selectedMode(
  modes: PeripheralMode[],
  params: Record<string, string | number | boolean> | null | undefined,
): PeripheralMode | null {
  if (modes.length === 0) return null
  const mode = modes.find(m => m.id === params?.[MODE_PARAM_KEY]) ?? modes[0]
  if (mode.id !== 'complementary') return mode

  // 从器件表的通道全集中选择成对引脚和比较值，使界面、预检和导出报告一致。
  const pairs = selectedPairs(params?.pairs)
  const pins = pairs.flatMap(c => [c.main, c.complementary])
  return {
    ...mode,
    pins: mode.pins?.filter(role => pins.some(pin => pin === role)),
    params: mode.params?.filter(key =>
      !complementaryChannels.some(c => c.duty === key) || pairs.some(c => c.duty === key)),
  }
}

/** 按 mode 声明的参数键过滤参数表；未声明 params 时返回全部。 */
export function filterParamsForMode<T>(
  entries: [string, T][],
  mode: PeripheralMode | null,
): [string, T][] {
  if (!mode?.params?.length) return entries
  const keys = new Set(mode.params)
  return entries.filter(([key]) => keys.has(key))
}

/**
 * mode 需要的核心角色：显式 pins:[] 表示该模式无引脚，直接返回 []；
 * 缺省 pins 或过滤后无合法角色时仍回退到 fallback（保持既有模式行为）。
 */
export function rolesForMode(mode: PeripheralMode | null, fallback: string[], available = fallback): string[] {
  if (!mode || mode.pins === undefined) return fallback
  if (mode.pins.length === 0) return []
  const allowed = new Set(available)
  const roles = mode.pins.filter((role) => allowed.has(role))
  return roles.length > 0 ? roles : fallback
}

/** 该 mode 能否被代码生成器处理（缺省 true）。 */
export function isCodegenSupported(mode: PeripheralMode | null): boolean {
  return mode?.codegen !== false
}
