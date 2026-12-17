// BLE 协议栈规则（M12，契约 D3/D7；M19.5 唯一栈 wchble + Trouble）：
// 设备能力 / LSE 引脚 / 设备名长度 / MAC 格式 / 数据声明的角色与资源。
// 纯函数：只在 features.ble 开启时输出；未启用时零冲突（数据驱动，不做芯片名分支）。
import { DEFAULT_BLE_CONFIG } from '@/model/types/project'
import { defaultClock, matchPreset } from '@/model/clock'
import { BLE_NAME_BUDGET, planBleAdvertising } from '@/model/ble/advertising'
import { interruptIndex, irqKey } from '@/model/irq'
import type { ConflictContext } from './context'

// 保留 UI 既有导入接口（ProjectSettingsView/BleWorkspaceView）
export { BLE_NAME_BUDGET }

/** LSE 晶振引脚（CH58x 板级约定 X32KI/X32KO；HAL 无复用映射，契约核实事实）。 */
const LSE_PINS = ['PA10', 'PA11'] as const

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

  // ---- M19.5：设备不支持 BLE（未声明 ble 能力）→ 明确阻塞，绝不静默回退 ----
  if (!cap) {
    push({
      code: 'BLE_BACKEND_UNSUPPORTED',
      level: 'error',
      message: `${data.chip.chip} 未声明 BLE 能力（peripherals.json 无 ble 节），不能启用 BLE；请选用支持 BLE 的器件`,
    })
    return
  }

  // ---- M19：数据声明的实例能力与资源 ----
  if (!cap.roles.includes(ble.role)) {
    push({
      code: 'BLE_ROLE_UNSUPPORTED',
      level: 'error',
      message: `${data.chip.chip} 的 BLE 后端不支持角色「${ble.role}」（可用：${cap.roles.join('、')}）`,
    })
  }
  // 与导入/store/面板共用规范键与后者生效策略
  const irqIndex = interruptIndex(config.interrupts, data.interrupts)
  const disabledIrqs = cap.interrupts
    .filter((name) => irqIndex.get(irqKey(name))?.enabled === false)
    .map((name) => irqIndex.get(irqKey(name))?.irq ?? name)
  if (disabledIrqs.length > 0) {
    push({
      code: 'BLE_IRQ_DISABLED',
      level: 'error',
      message: `BLE 依赖 ${disabledIrqs.join('、')} 中断，但 NVIC 配置已将其禁用；请恢复中断或关闭 BLE`,
    })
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

  // ---- 设备名：与 wchble 生成共用广播包规划与错误码（GAP 248；广播/扫描响应 31）----
  const advertised = planBleAdvertising(ble)
  if ('error' in advertised) {
    push({ code: advertised.code, level: 'error', message: advertised.error })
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
