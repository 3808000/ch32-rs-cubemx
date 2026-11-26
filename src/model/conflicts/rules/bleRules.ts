// BLE 协议栈规则（M12，契约 D2/D3/D7）：运行时耦合 / LSE 引脚 / ADC 抢占 / 设备名长度 / MAC 格式。
// 纯函数：只在 features.ble 开启时输出；未启用时零冲突（数据驱动，不做芯片名分支）。
import { DEFAULT_BLE_CONFIG, type BleConfig } from '@/model/types/project'
import { defaultClock, matchPreset } from '@/model/clock'
import type { ConflictContext } from './context'

/** 广播/扫描响应负载上限 31 字节（含 TLV 头），对齐 A2 模板（codegen/ch58x/ble.ts）。 */
const BLE_PAYLOAD_MAX = 31
/** 广播包 TLV 组成（按 A2 模板逐字）：flags 3 + manufacturer 5 + 名称 TLV 头 2 + power 3。 */
const ADV_FLAGS = 3
const ADV_MANUFACTURER = 5 // 0x04 + type + 0xD7 0x07 0x01
const ADV_SERVICE_UUID = 4 // 0x03 + type + uuid16（仅 peripheral）
const ADV_POWER = 3 // 0x02 + type + 0dBm（仅 broadcaster）
const TLV_HEADER = 2
/** 广播短名截断上限（模板 shortNameBytes 默认 8 字节，不切断 UTF-8 码点）。 */
const SHORT_NAME_MAX_BYTES = 8
const SCAN_RSP_POWER = 3
/** GAP 设备名硬上限（GAP_DEVICE_NAME_LEN / 模板 BLE_NAME_MAX_BYTES）。 */
const GAP_NAME_MAX = 248

/** 广播包/扫描响应中设备名的有效字节预算（完整名在扫描响应：31 - TLV 头 - power；observer 不广播名字）。 */
export const BLE_NAME_BUDGET: Record<BleConfig['role'], number> = {
  peripheral: BLE_PAYLOAD_MAX - TLV_HEADER - SCAN_RSP_POWER, // 26
  broadcaster: BLE_PAYLOAD_MAX - TLV_HEADER, // 29
  observer: GAP_NAME_MAX, // 不占用广播包
}

/** LSE 晶振引脚（CH58x 板级约定 X32KI/X32KO；HAL 无复用映射，契约核实事实）。 */
const LSE_PINS = ['PA10', 'PA11'] as const

/** UTF-8 字节数（设备名三处同步均按字节计长度）。 */
function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

/** 广播短名的实际字节数（模板按 8 字节截断且不切断 UTF-8 码点）。 */
function shortNameBytes(text: string, max = SHORT_NAME_MAX_BYTES): number {
  let used = 0
  for (const ch of text) {
    const b = new TextEncoder().encode(ch).length
    if (used + b > max) break
    used += b
  }
  return used
}

/** 广播包总长（含 TLV 头；observer 不广播名字 → 0）。 */
function advPayloadBytes(role: BleConfig['role'], shortBytes: number): number {
  if (role === 'broadcaster') return ADV_FLAGS + ADV_MANUFACTURER + TLV_HEADER + shortBytes + ADV_POWER
  if (role === 'peripheral') return ADV_FLAGS + ADV_MANUFACTURER + ADV_SERVICE_UUID + TLV_HEADER + shortBytes
  return 0
}

/** 扫描响应总长（含 TLV 头；observer 不发扫描响应 → 0）。 */
function scanRspPayloadBytes(role: BleConfig['role'], nameBytes: number): number {
  if (role === 'broadcaster') return TLV_HEADER + nameBytes
  if (role === 'peripheral') return TLV_HEADER + nameBytes + SCAN_RSP_POWER
  return 0
}

/** 解析静态随机地址，返回 HCI 低字节在前的顺序。 */
export function parseBleStaticAddress(mac: string | undefined): number[] | null {
  const text = mac?.trim()
  if (!text || !/^[0-9a-f]{2}([:-][0-9a-f]{2}){5}$/i.test(text)) return null
  const address = text.split(/[:-]/).map((byte) => Number.parseInt(byte, 16))
  if ((address[0] & 0xc0) !== 0xc0) return null
  const randomHigh = address[0] & 0x3f
  const tail = address.slice(1)
  if (
    (randomHigh === 0 && tail.every((byte) => byte === 0)) ||
    (randomHigh === 0x3f && tail.every((byte) => byte === 0xff))
  ) return null
  return address.reverse()
}

export const BLE_STATIC_ADDRESS_HINT =
  '请输入静态随机地址（人读序首字节 C0–FF，随机位须同时含 0 和 1），例如 C2:11:22:33:44:55'

export function runBleRules(ctx: ConflictContext): void {
  const { config, data, pins, push } = ctx

  // 未启用 BLE → 零冲突（所有 BLE 规则的前置条件）
  if (!config.features?.ble) return

  const ble = config.ble ?? DEFAULT_BLE_CONFIG
  const cap = data.peripherals.ble

  // ---- M19：数据声明的实例能力与资源 ----
  if (cap) {
    if (!cap.roles.includes(ble.role)) {
      push({
        code: 'BLE_ROLE_UNSUPPORTED',
        level: 'error',
        message: `${data.chip.chip} 的 BLE 后端不支持角色「${ble.role}」（可用：${cap.roles.join('、')}）`,
      })
    }
    const disabledIrqs = (config.interrupts ?? [])
      .filter((i) => cap.interrupts.includes(i.irq) && !i.enabled)
      .map((i) => i.irq)
    if (disabledIrqs.length > 0) {
      push({
        code: 'BLE_IRQ_DISABLED',
        level: 'error',
        message: `BLE 依赖 ${disabledIrqs.join('、')} 中断，但 NVIC 配置已将其禁用；请恢复中断或关闭 BLE`,
      })
    }
    // M19 归档裁决（2026-11-26）：WCH blob shim 已归档，wchble 生成后端尚未接通，
    // 因此当前没有任何可导出的 BLE 后端——BLE 工程一律阻塞导出，绝不静默回退。
    if (!cap.backends.some((b) => b.exportable)) {
      const wanted = ble.backend ? `「${ble.backend}」` : ''
      push({
        code: 'BLE_BACKEND_UNSUPPORTED',
        level: 'error',
        message: `器件数据中没有可导出的 BLE 后端${wanted}；WCH blob shim 已归档，请检查 peripherals.json 的 ble.backends`,
      })
    } else if (ble.backend) {
      const backend = cap.backends.find((b) => b.id === ble.backend)
      if (!backend || !backend.exportable) {
        push({
          code: 'BLE_BACKEND_UNSUPPORTED',
          level: 'error',
          message: `BLE 后端「${ble.backend}」当前不可导出（${backend?.notes ?? '未在器件数据中声明'}）；请选择可导出的后端`,
        })
      }
    }
    if (cap.requires?.lse && ble.clock32k === 'lsi') {
      push({
        code: 'BLE_CLOCK_UNSUPPORTED',
        level: 'error',
        peripheral: cap.instance,
        message: 'wchble 导出要求外部 32.768 kHz 晶振，请将 BLE 32K 时钟源设为 LSE',
      })
    }
    const clock = config.clock ?? defaultClock(data.clock)
    if (cap.clockPreset && matchPreset(data.clock, clock)?.id !== cap.clockPreset) {
      const required = data.clock.presets.find((preset) => preset.id === cap.clockPreset)?.label
      push({
        code: 'BLE_SYSCLK_UNSUPPORTED',
        level: 'error',
        message: `wchble 导出要求系统时钟预设 ${required ?? cap.clockPreset}，请在时钟树应用该预设`,
      })
    }
    if (cap.console) {
      const { pin, peripheral } = cap.console
      const busy = pins.filter((assignment) =>
        assignment.pin === pin || assignment.function?.startsWith(`${peripheral}_`),
      )
      if (busy.length > 0 || config.peripherals?.[peripheral]?.enabled) {
        push({
          code: 'BLE_CONSOLE_IN_USE',
          level: 'error',
          ...(busy.length > 0 ? { pins: busy.map((assignment) => assignment.pin) } : { peripheral }),
          message: `BLE 诊断控制台占用 ${peripheral} 和 ${pin}，请释放冲突资源后导出`,
        })
      }
    }
  }

  // ---- D2 运行时耦合：ble ⇒ embassy（生成期兜底；导入不一致的工程会报错） ----
  if (!config.features.embassy) {
    push({
      code: 'BLE_REQUIRES_EMBASSY',
      level: 'error',
      message: 'BLE 协议栈依赖 embassy 运行时（features.ble 必须同时开启 features.embassy）',
    })
  }

  // ---- D3 LSE 引脚：BLE 强制 SelRTCClock=LSE（mod.rs 硬编码），PA10/PA11 不可再分配 ----
  const lseUsed = LSE_PINS.filter((name) => pins.some((a) => a.pin === name))
  if (lseUsed.length > 0) {
    push({
      code: 'BLE_LSE_PIN_IN_USE',
      level: 'error',
      message: `${lseUsed.join('、')} 是 LSE 32.768kHz 晶振引脚（X32KI/X32KO），BLE 强制使用 LSE 时钟，启用 BLE 后不可复用`,
      pins: lseUsed,
    })
  }

  // ---- 设备名：GAP 名 ≤248 字节；扫描响应完整名 TLV / 广播包 ≤31 字节 ----
  // 广播包短名按模板截断为 8 字节（buf 不会因长名溢出），完整名走扫描响应，
  // 因此实际名称预算按角色不同：peripheral 26 / broadcaster 29 / observer 仅受 GAP 248 限制。
  const nameBytes = utf8Bytes(ble.deviceName ?? '')
  const advLen = advPayloadBytes(ble.role, shortNameBytes(ble.deviceName ?? ''))
  const rspLen = scanRspPayloadBytes(ble.role, nameBytes)
  const nameBudget = BLE_NAME_BUDGET[ble.role]
  if (nameBytes > GAP_NAME_MAX) {
    push({
      code: 'BLE_NAME_TOO_LONG',
      level: 'error',
      message: `设备名 UTF-8 共 ${nameBytes} 字节，超过 GAP 名上限 ${GAP_NAME_MAX} 字节；请缩短设备名（${ble.role} 的广播/扫描响应名称上限 ${nameBudget} 字节）`,
    })
  } else if (advLen > BLE_PAYLOAD_MAX || rspLen > BLE_PAYLOAD_MAX) {
    push({
      code: 'BLE_NAME_TOO_LONG',
      level: 'error',
      message: `设备名 UTF-8 共 ${nameBytes} 字节，超过 ${ble.role} 的 ${BLE_PAYLOAD_MAX} 字节广播/扫描响应上限（广播包 ${advLen} 字节 · 扫描响应 ${rspLen} 字节；本角色名称上限 ${nameBudget} 字节，广播短名截断为 ${SHORT_NAME_MAX_BYTES} 字节）；请缩短设备名`,
    })
  }

  // ---- 自定义 MAC 必须能用作静态随机地址 ----
  if (ble.macSource === 'custom' && !parseBleStaticAddress(ble.mac)) {
    push({
      code: 'BLE_MAC_INVALID',
      level: 'error',
      message: `自定义 MAC「${ble.mac ?? ''}」无效。${BLE_STATIC_ADDRESS_HINT}`,
    })
  }
}
