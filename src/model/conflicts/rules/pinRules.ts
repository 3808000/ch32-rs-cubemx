// 引脚与信号级规则：引脚存在性 / 可配置性 / HAL 后端不支持 / 特殊引脚锁定 / 重复配置 /
// 标签重名 / AF 信号重复与 remap 合法性 / ADC 通道重复。
import { peripheralOfSignal, remapValuesFor } from '@/model/device'
import { isRustKeyword, labelToIdent, normalizeIdent, pinFieldIdent, sanitizePrefix } from '@/model/naming'
import type { ConflictContext } from './context'

// 保留对外导出（原定义位于本文件，测试与旧导入仍可用）。
export { labelToIdent }

export function runPinRules(ctx: ConflictContext): void {
  const { config, data, pins, pinByName, unlocked, push } = ctx

  // ---- 引脚级基础规则 ----
  const seenPins = new Map<string, number>()
  const reportedHalUnsupported = new Set<string>()
  for (const a of pins) {
    const chipPin = pinByName.get(a.pin)
    if (!chipPin) {
      push({ code: 'UNKNOWN_PIN', level: 'error', message: `引脚 ${a.pin} 不存在于 ${data.chip.chip}`, pins: [a.pin] })
      continue
    }
    seenPins.set(a.pin, (seenPins.get(a.pin) ?? 0) + 1)
    // HAL 后端未实现该引脚的驱动能力（数据层 halUnsupported）：只要有分配即拦截，未分配不报。
    // 同一引脚重复分配只报一次（DUPLICATE_PIN 另行负责重复计数）。
    if (chipPin.halUnsupported && !reportedHalUnsupported.has(a.pin)) {
      reportedHalUnsupported.add(a.pin)
      push({
        code: 'HAL_PIN_UNSUPPORTED',
        level: 'error',
        message: `引脚 ${a.pin} 的 HAL 后端不支持：${chipPin.halUnsupported}`,
        pins: [a.pin],
      })
    }
    if (chipPin.type !== 'IO') {
      push({ code: 'PIN_NOT_CONFIGURABLE', level: 'error', message: `${a.pin} 是 ${chipPin.type} 引脚，不可配置`, pins: [a.pin] })
    }
    if (chipPin.special && chipPin.special !== 'osc' && !unlocked.includes(a.pin)) {
      const kindText = chipPin.special === 'nrst' ? 'NRST' : chipPin.special === 'swd' ? 'SWD 调试' : 'BOOT'
      push({
        code: 'SPECIAL_PIN_LOCKED',
        level: 'error',
        message: `${a.pin} 默认用作 ${kindText}，需显式解锁后才能配置（NRST 由选项字节控制）`,
        pins: [a.pin],
      })
    }
  }
  for (const [pin, n] of seenPins) {
    if (n > 1) push({ code: 'DUPLICATE_PIN', level: 'error', message: `引脚 ${pin} 被配置了 ${n} 次`, pins: [pin] })
  }

  // ---- 命名前缀 / 关键字校验（warning：生成器已确定性规范化） ----
  const rawPrefix = config.naming?.prefix?.trim() ?? ''
  if (rawPrefix) {
    const safePrefix = sanitizePrefix(rawPrefix)
    if (safePrefix !== rawPrefix) {
      push({
        code: 'RUST_IDENT_INVALID',
        level: 'warning',
        message: safePrefix
          ? `命名前缀「${rawPrefix}」不是合法 Rust 标识符，已规范化为「${safePrefix}」`
          : `命名前缀「${rawPrefix}」无法生成合法 Rust 标识符，已忽略前缀`,
      })
    }
  }
  const warnedKeyword = new Set<string>()
  for (const a of pins) {
    if (!a.label) continue
    const normalized = normalizeIdent(a.label)
    if (!normalized || !isRustKeyword(normalized) || warnedKeyword.has(a.pin)) continue
    warnedKeyword.add(a.pin)
    push({
      code: 'RUST_IDENT_INVALID',
      level: 'warning',
      message: `${a.pin} 的标签「${a.label}」是 Rust 关键字，生成标识符为 ${pinFieldIdent(config, a)}`,
      pins: [a.pin],
    })
  }

  // ---- 最终 Rust 字段名重名（标签回退 / 前缀 / 关键字转义后统一判定） ----
  const labelSeen = new Map<string, string[]>()
  for (const a of pins) {
    if (!pinByName.has(a.pin)) continue
    const ident = pinFieldIdent(config, a)
    if (!ident) continue
    const arr = labelSeen.get(ident) ?? []
    arr.push(a.pin)
    labelSeen.set(ident, arr)
  }
  for (const [ident, owners] of labelSeen) {
    if (owners.length > 1) {
      push({
        code: 'DUPLICATE_LABEL',
        level: 'warning',
        message: `生成的 Rust 标识符重名（${ident}）：${owners.join('、')}，将自动追加后缀区分`,
        pins: owners,
      })
    }
  }

  // ---- AF / ANALOG 信号规则 ----
  const signalOwners = new Map<string, string[]>()
  const adcOwners = new Map<string, string[]>()
  for (const a of pins) {
    if (a.mode === 'AF' && a.function) {
      const arr = signalOwners.get(a.function) ?? []
      arr.push(a.pin)
      signalOwners.set(a.function, arr)

      const values = remapValuesFor(data, a.pin, a.function)
      if (values.length === 0) {
        push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${a.pin} 不支持信号 ${a.function}（数据层无 remap 记录）`, pins: [a.pin], peripheral: peripheralOfSignal(a.function) ?? undefined })
      } else if (a.remap !== undefined && !values.includes(a.remap)) {
        push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${a.pin} 承载 ${a.function} 的 remap 只能是 ${values.join('/')}，当前 ${a.remap}`, pins: [a.pin] })
      }
    }
    if (a.mode === 'ANALOG' && a.function) {
      const arr = adcOwners.get(a.function) ?? []
      arr.push(a.pin)
      adcOwners.set(a.function, arr)
      const chipPin = pinByName.get(a.pin)
      if (chipPin && !(chipPin.adc ?? []).includes(a.function)) {
        push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${a.pin} 没有 ADC 通道 ${a.function}`, pins: [a.pin] })
      }
    }
  }
  for (const [sig, owners] of signalOwners) {
    if (owners.length > 1) push({ code: 'AF_SIGNAL_DUPLICATE', level: 'error', message: `信号 ${sig} 被分配到多个引脚：${owners.join('、')}`, pins: owners })
  }
  for (const [ch, owners] of adcOwners) {
    if (owners.length > 1) push({ code: 'ANALOG_DUPLICATE', level: 'error', message: `ADC 通道 ${ch} 被多次分配：${owners.join('、')}`, pins: owners })
  }
}