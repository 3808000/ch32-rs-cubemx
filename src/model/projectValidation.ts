// 文件、恢复快照与直接调用生成器的配置都来自不可信输入。先检查结构，再按器件描述检查参数。
import type { Conflict } from '@/model/types'

function record(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function stringList(value: unknown): value is string[] {
  return Array.isArray(value) && value.every(item => typeof item === 'string')
}

function nonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function invalid(path: string, expected: string): Conflict {
  return { code: 'PROJECT_CONFIG_INVALID', level: 'error', message: `工程配置 ${path} 应为${expected}` }
}

/** 可选字段缺省时由解析器补全。保留旧工程缺少引脚 params 的兼容性。 */
export function projectShapeError(config: unknown): Conflict | null {
  if (!record(config)) return invalid('cube.json', '对象')
  const { peripherals = {}, dma = [], pins = [], groups = [], clock, naming } = config
  if (config.features !== undefined) {
    if (!record(config.features)) return invalid('features', '对象')
    for (const key of ['embassy', 'debugPrint', 'ble']) {
      const value = config.features[key]
      if (value !== undefined && typeof value !== 'boolean') return invalid(`features.${key}`, '布尔值')
    }
  }
  if (config.unlockedPins !== undefined && !stringList(config.unlockedPins)) return invalid('unlockedPins', '字符串数组')
  const { interrupts = [] } = config
  if (!Array.isArray(interrupts)) return invalid('interrupts', '数组')
  for (const [i, entry] of interrupts.entries()) {
    const path = `interrupts[${i}]`
    if (!record(entry)) return invalid(path, '对象')
    if (typeof entry.irq !== 'string' || !entry.irq.trim()) return invalid(`${path}.irq`, '非空字符串')
    if (typeof entry.enabled !== 'boolean') return invalid(`${path}.enabled`, '布尔值')
    if (!nonnegativeInteger(entry.priority) || entry.priority > 15) return invalid(`${path}.priority`, '0 至 15 的整数')
  }
  if (!record(peripherals)) return invalid('peripherals', '对象')
  for (const [id, state] of Object.entries(peripherals)) {
    const path = `peripherals.${id}`
    if (!record(state)) return invalid(path, '对象')
    if (typeof state.enabled !== 'boolean') return invalid(`${path}.enabled`, '布尔值')
    if (!record(state.params)) return invalid(`${path}.params`, '对象')
    if (state.remap !== undefined && !nonnegativeInteger(state.remap)) return invalid(`${path}.remap`, '非负整数')
  }
  if (!Array.isArray(dma)) return invalid('dma', '数组')
  for (const [i, entry] of dma.entries()) {
    const path = `dma[${i}]`
    if (!record(entry)) return invalid(path, '对象')
    if (typeof entry.peripheral !== 'string' || !entry.peripheral.trim()) return invalid(`${path}.peripheral`, '非空字符串')
    if (!nonnegativeInteger(entry.channel)) return invalid(`${path}.channel`, '非负整数')
    if (entry.request !== undefined && !nonnegativeInteger(entry.request)) return invalid(`${path}.request`, '非负整数')
  }
  if (!Array.isArray(pins)) return invalid('pins', '数组')
  for (const [i, pin] of pins.entries()) {
    const path = `pins[${i}]`
    if (!record(pin)) return invalid(path, '对象')
    if (typeof pin.pin !== 'string' || !pin.pin.trim()) return invalid(`${path}.pin`, '非空字符串')
    if (typeof pin.mode !== 'string' || !['INPUT', 'OUTPUT', 'AF', 'ANALOG', 'RESERVED'].includes(pin.mode)) {
      return invalid(`${path}.mode`, '有效的引脚模式')
    }
    for (const key of ['label', 'function']) {
      if (pin[key] !== undefined && typeof pin[key] !== 'string') return invalid(`${path}.${key}`, '字符串')
    }
    if (pin.remap !== undefined && !nonnegativeInteger(pin.remap)) return invalid(`${path}.remap`, '非负整数')
    if (pin.params !== undefined && !record(pin.params)) return invalid(`${path}.params`, '对象')
  }
  if (!Array.isArray(groups)) return invalid('groups', '数组')
  for (const [i, group] of groups.entries()) {
    if (!record(group) || typeof group.name !== 'string') return invalid(`groups[${i}].name`, '字符串')
    if (!stringList(group.pins)) return invalid(`groups[${i}].pins`, '字符串数组')
  }
  if (record(clock) && clock.locked !== undefined && !stringList(clock.locked)) return invalid('clock.locked', '字符串数组')
  if (record(naming) && naming.prefix !== undefined && typeof naming.prefix !== 'string') return invalid('naming.prefix', '字符串')
  return null
}
