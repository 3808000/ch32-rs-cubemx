// wchble 的扫描响应可容纳 31 字节，完整名称 TLV 占用两个头字节。
import type { BleConfig } from '@/model/types'
import { DEFAULT_BLE_CONFIG } from '@/model/types/project'

const PAYLOAD_MAX = 31
const GAP_NAME_MAX = 248
const NAME_MAX = PAYLOAD_MAX - 2

export const BLE_NAME_BUDGET: Record<BleConfig['role'], number> = {
  peripheral: NAME_MAX,
  broadcaster: NAME_MAX,
  observer: GAP_NAME_MAX,
}

type AdvertisingResult =
  | { code: 'BLE_NAME_TOO_LONG'; error: string }
  | { name: string; advData: number[]; scanData: number[]; notes: string[] }

/** 冲突检查和生成使用同一 UTF-8 编码及包布局。旧角色仅检查名称预算，保留配置。 */
export function planBleAdvertising(ble: BleConfig): AdvertisingResult {
  const name = ble.deviceName ?? DEFAULT_BLE_CONFIG.deviceName
  const bytes = new TextEncoder().encode(name)
  const limit = BLE_NAME_BUDGET[ble.role]
  if (bytes.length > limit) {
    const reason = bytes.length > GAP_NAME_MAX
      ? `超过 GAP 名上限 ${GAP_NAME_MAX} 字节`
      : `超过扫描响应 ${PAYLOAD_MAX} 字节上限（名称最多 ${limit} 字节）`
    return { code: 'BLE_NAME_TOO_LONG', error: `设备名 UTF-8 共 ${bytes.length} 字节，${reason}，请缩短设备名` }
  }
  if (ble.role !== 'peripheral') return { name, advData: [], scanData: [], notes: [] }

  // Flags + 完整 16 位服务 UUID 列表，名称放不下时整体移入扫描响应。
  const uuid = ble.serviceUuid16
  const advData = [0x02, 0x01, 0x06, 0x03, 0x03, uuid & 0xff, (uuid >> 8) & 0xff]
  const nameTlv = [bytes.length + 1, 0x09, ...bytes]
  if (advData.length + nameTlv.length <= PAYLOAD_MAX) {
    return { name, advData: [...advData, ...nameTlv], scanData: [], notes: [] }
  }
  return {
    name, advData, scanData: nameTlv,
    notes: [`设备名 ${bytes.length} 字节超过广播包余量，已放入扫描响应（SCAN_RSP）`],
  }
}
