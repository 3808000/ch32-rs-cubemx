// 外设级规则：USART TX/RX 缺失 / remap 表与引脚组合校验 / 引脚被其它驱动占用（单例语义）。
// M20.1：角色/remap/占用消费统一外设描述（与 derivePeripheralUsage 同源）。
import { categoryOfPeripheral, peripheralOfSignal } from '@/model/device'
import { findPeripheralDescriptor, onChipParamConflicts, planActivationPins } from '@/model/peripherals/descriptor'
import type { ConflictContext } from './context'

export function runPeripheralRules(ctx: ConflictContext): void {
  const { data, pins, peripherals, push } = ctx

  // ---- 外设级规则 ----
  const afByPeripheral = new Map<string, { pin: string; signal: string; remap?: number }[]>()
  for (const a of pins) {
    if (a.mode !== 'AF' || !a.function) continue
    const peri = peripheralOfSignal(a.function)
    if (!peri) continue
    const arr = afByPeripheral.get(peri) ?? []
    arr.push({ pin: a.pin, signal: a.function, remap: a.remap })
    afByPeripheral.set(peri, arr)
  }

  for (const [id, state] of Object.entries(peripherals)) {
    if (!state.enabled) continue
    const cat = categoryOfPeripheral(id)
    const afPins = afByPeripheral.get(id) ?? []
    const desc = findPeripheralDescriptor(data.peripherals, id)

    // 片内实例（如 IWDG）：按数据校验已启用参数（类型/整数/边界/枚举），无引脚规则。
    if (desc?.kind === 'onChip') {
      for (const c of onChipParamConflicts(desc, state.params ?? {})) push(c)
      continue
    }

    if (cat === 'usart') {
      const hasTx = afPins.some((p) => p.signal === `${id}_TX`)
      const hasRx = afPins.some((p) => p.signal === `${id}_RX`)
      if (!hasTx) push({ code: 'USART_TX_MISSING', level: 'warning', message: `${id} 已启用但未分配 TX 引脚`, peripheral: id })
      if (!hasRx) push({ code: 'USART_RX_MISSING', level: 'warning', message: `${id} 已启用但未分配 RX 引脚`, peripheral: id })

      // remap 表校验只适用于 PCFR 分组模型（const 泛型 REMAP 必须全组一致）。
      // per_pin_af（H4）的 AF 是每引脚独立的：合法性已由上方 remapValuesFor(pin, signal) 逐引脚校验，
      // TX/RX 可用不同 AF 号；peripherals.json 的 remaps 只是 UI 分组代表，不能用来限制组合。
      // 缺 inst（desc 为 null）时跳过 remap 表校验，TX/RX 缺失告警仍按信号前缀给出（保留旧行为）。
      if (desc && afPins.length > 0 && data.chip.remapModel !== 'per_pin_af') {
        // 逐引脚候选：报 REMAP_UNDEFINED 同时累积交集（诊断顺序：先 undefined，后 mismatch）。
        let common: Set<number> | null = null
        for (const p of afPins) {
          const sigShort = p.signal.slice(id.length + 1).toLowerCase()
          const candidates = desc.remaps.filter((r) => r.roles[sigShort] === p.pin)
          if (candidates.length === 0) {
            push({ code: 'REMAP_UNDEFINED', level: 'error', message: `${id} 的 ${p.signal} 不在 ${p.pin} 的任何 remap 档`, pins: [p.pin], peripheral: id })
          }
          const candidateRemaps = new Set(candidates.map((r) => r.remap))
          if (common === null) {
            common = candidateRemaps
          } else {
            const previous: Set<number> = common
            common = new Set([...previous].filter((remap) => candidateRemaps.has(remap)))
          }
        }
        if (common !== null && common.size === 0 && afPins.length > 1) {
          push({
            code: 'REMAP_MISMATCH',
            level: 'error',
            message: `${id} 各引脚的 remap 档无交集（${afPins.map((p) => `${p.pin}:${p.signal}`).join('、')}），Uart::new::<N> 无法同时满足`,
            pins: afPins.map((p) => p.pin),
            peripheral: id,
          })
        }
        // 用户锁定的 remap 与数据不一致
        for (const p of afPins) {
          if (p.remap !== undefined && common !== null && !common.has(p.remap)) {
            push({ code: 'REMAP_MISMATCH', level: 'error', message: `${id} 锁定 remap=${p.remap} 与引脚组合不兼容`, pins: [p.pin], peripheral: id })
          }
        }
      }
    }

    // PIN_CONSUMED_TWICE：启用的外设所需引脚被其它驱动/GPIO 占用。
    // ADC 只占用实际分配为 ANALOG 的通道（未分配的通道不进生成代码，不构成单例冲突）。
    if (cat === 'adc' || !desc) continue
    const row = desc.remaps.find((x) => x.remap === (state.remap ?? desc.remaps[0]?.remap))
    if (!row) continue
    for (const need of planActivationPins(desc.kind, desc.id, row.roles, desc.coreRoles)) {
      const a = pins.find((x) => x.pin === need.pin)
      if (!a) continue // 未配置 → 缺引脚警告已覆盖
      if (a.mode === 'AF' && a.function === need.signal) continue
      push({
        code: 'PIN_CONSUMED_TWICE',
        level: 'error',
        message: `${need.pin} 已被 ${a.mode}${a.function ? `/${a.function}` : ''} 占用，${id} 无法再取得该引脚（Rust 单例语义）`,
        pins: [need.pin],
        peripheral: id,
      })
    }
  }
}
