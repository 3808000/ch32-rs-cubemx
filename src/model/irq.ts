// 配置匹配与 PAC 生成使用同一个键，界面和工程文件保留器件表中的原名。
import type { InterruptConfig, InterruptsData } from '@/model/types'

export function irqKey(name: string): string {
  return name.trim().toUpperCase()
}

export function irqDisplayName(name: string, table: InterruptsData): string {
  const key = irqKey(name)
  return table.irqs.find(entry => irqKey(entry.name) === key)?.name ?? name.trim()
}

/** 重复项按最后一条配置生效，保留键首次出现的位置，包含显式关闭的条目。 */
export function interruptIndex(entries: readonly InterruptConfig[] | undefined, table: InterruptsData) {
  const result = new Map<string, InterruptConfig>()
  if (!Array.isArray(entries)) return result
  const names = new Map(table.irqs.map(({ name }) => [irqKey(name), name]))
  for (const entry of entries) {
    if (typeof entry?.irq !== 'string') continue
    const key = irqKey(entry.irq)
    if (!key) continue
    result.set(key, { ...entry, irq: names.get(key) ?? entry.irq.trim() })
  }
  return result
}

export function normalizeInterrupts(entries: readonly InterruptConfig[] | undefined, table: InterruptsData): InterruptConfig[] {
  return [...interruptIndex(entries, table).values()]
}

/** 优先级夹取到 PFIC 支持的 0..15；非整数取整，非法值回落 P0。 */
export function clampIrqPriority(priority: number): number {
  if (!Number.isFinite(priority)) return 0
  return Math.max(0, Math.min(15, Math.trunc(priority)))
}
