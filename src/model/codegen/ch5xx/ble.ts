// M19.5：wchble 后端 BLE 生成计划（CH582M + ch5xx-hal）。
// 只做纯计算与渲染：从 BleConfig 得到广播数据、静态随机地址、GATT UUID 与间隔，
// 渲染 src/generated/{ble,board,diag,entropy}.rs。校验失败返回 error（阻止导出）。
//
// 安全（M19.5）：生成物固定为「Secure Connections + LE Legacy Pairing 兼容 + 受保护 GATT
// + 分段 P-256 ECDH」。BLE 启动前采集板端熵并执行健康检查。
import type { Conflict, GeneratedFile, ProjectConfig } from '@/model/types'
import { BLE_STATIC_ADDRESS_HINT, parseBleStaticAddress } from '@/model/conflicts/rules/bleRules'
import { planBleAdvertising } from '@/model/ble/advertising'
import { DEFAULT_BLE_CONFIG, DEFAULT_WCHBLE_ADDRESS } from '@/model/types/project'
import { render } from '../render'
import { BLE_BOARD_RS_TPL, BLE_DIAG_RS_TPL, BLE_RS_TPL } from './templates/bleRs'
import { ENTROPY_RS_TPL } from './templates/entropyRs'

/** wchble 安全候选：LE 1M、ATT MTU 64。包池另为 SMP 公钥预留 69 字节。 */
export const WCHBLE_MTU = 64
export const WCHBLE_VALUE_MAX = WCHBLE_MTU - 3
/** GAP(0x1800: 名称) + GATT(0x1801) + 服务 + notify + write + 两个 CCCD。 */
const ATTRIBUTE_COUNT = 12

export interface BlePlan {
  name: string
  /** LSB first（HCI/LL 线上顺序）。 */
  address: number[]
  advData: number[]
  scanData: number[]
  serviceUuid: number
  notifyUuid: number
  writeUuid: number
  intervalMs: number
  mtu: number
  valueMax: number
  attributeCount: number
  notes: string[]
}

export interface BlePlanResult {
  plan?: BlePlan
  error?: string
  code?: Conflict['code']
}

/** 从 BleConfig 计算广播/扫描响应；名字放不下时返回共享规划的错误码与描述。 */
export function planBle(config: ProjectConfig): BlePlanResult {
  const ble = config.ble ?? DEFAULT_BLE_CONFIG
  if (ble.role !== 'peripheral') {
    return {
      code: 'BLE_ROLE_UNSUPPORTED',
      error: `wchble 首版只导出 peripheral 角色（当前：${ble.role}）；Broadcaster/Observer 保留配置但不开放导出`,
    }
  }
  const clock32k = ble.clock32k ?? 'lse'
  if (clock32k !== 'lse') {
    return {
      code: 'BLE_CLOCK_UNSUPPORTED',
      error: 'wchble 首版要求外部 32.768 kHz 晶振（32K 时钟源 LSE）；LSI 档未验证，不能导出',
    }
  }

  const advertised = planBleAdvertising(ble)
  if ('error' in advertised) return advertised
  const { name, advData, scanData, notes } = advertised

  let address: number[]
  if (ble.macSource === 'custom') {
    const parsed = parseBleStaticAddress(ble.mac)
    if (!parsed) return { code: 'BLE_MAC_INVALID', error: `自定义 MAC「${ble.mac ?? ''}」无效。${BLE_STATIC_ADDRESS_HINT}` }
    address = parsed
  } else {
    // wchble 不读取 ISP ROM 的出厂 MAC；缺省用固定静态随机地址，并诚实标注。
    address = parseBleStaticAddress(DEFAULT_WCHBLE_ADDRESS)!
    notes.push(`已使用固定测试地址 ${DEFAULT_WCHBLE_ADDRESS}，多板运行请为每板设置自定义地址`)
  }

  const intervalMs = Math.min(10240, Math.max(20, Math.round(ble.advIntervalMs)))

  return {
    plan: {
      name,
      address,
      advData,
      scanData,
      serviceUuid: ble.serviceUuid16,
      notifyUuid: ble.notifyUuid16,
      writeUuid: ble.writeUuid16,
      intervalMs,
      mtu: WCHBLE_MTU,
      valueMax: WCHBLE_VALUE_MAX,
      attributeCount: ATTRIBUTE_COUNT,
      notes,
    },
  }
}

const hex = (n: number) => `0x${(n & 0xffff).toString(16).toUpperCase()}`

/** 缺 plan 时统一的错误判定（validate 与调用方共用，避免诊断分支重复）。 */
export function blePlanError(planned: BlePlanResult): Conflict | null {
  if (planned.plan) return null
  return {
    code: planned.code ?? 'BLE_ROLE_UNSUPPORTED',
    level: 'error',
    message: planned.error ?? 'wchble 生成计划无效',
  }
}

export interface BleRenderResult {
  files: GeneratedFile[]
  notes: string[]
}

/** 渲染 BLE 生成区四个文件（只接有效 plan；缺 plan 由 blePlanError 先行判定）。 */
export function renderBle(plan: BlePlan): BleRenderResult {
  const vars = {
    name: plan.name.replace(/["\\\p{Cc}]/gu, (character) => {
      if (character === '"' || character === '\\') return `\\${character}`
      return `\\u{${character.charCodeAt(0).toString(16)}}`
    }),
    address: plan.address.map((b) => `0x${b.toString(16).padStart(2, '0')}`).join(', '),
    advData: plan.advData.map((b) => `0x${b.toString(16).padStart(2, '0')}`).join(', '),
    scanData: plan.scanData.map((b) => `0x${b.toString(16).padStart(2, '0')}`).join(', '),
    serviceUuid: hex(plan.serviceUuid),
    notifyUuid: hex(plan.notifyUuid),
    writeUuid: hex(plan.writeUuid),
    intervalMs: plan.intervalMs,
    mtu: plan.mtu,
    valueMax: plan.valueMax,
    attributeCount: plan.attributeCount,
  }
  return {
    files: [
      { path: 'src/generated/ble.rs', content: render(BLE_RS_TPL, vars) },
      { path: 'src/generated/board.rs', content: BLE_BOARD_RS_TPL },
      { path: 'src/generated/diag.rs', content: BLE_DIAG_RS_TPL },
      { path: 'src/generated/entropy.rs', content: ENTROPY_RS_TPL },
    ],
    notes: plan.notes,
  }
}
