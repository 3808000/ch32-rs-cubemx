// 生成期小工具：确定性命名/数值格式化 + 引脚与外设标识符换算。
// 约束：输出不含时间戳/随机值；同一输入必得同一字符串。
// 命名函数统一由 @/model/naming 提供，本文件保留原导出名以兼容既有导入。
import { identWithPrefix, labelToIdent, pinIdent } from '@/model/naming'
import type { DeviceData } from '@/model/types'

export { identWithPrefix, labelToIdent, pinIdent }

/** 工程名 → 合法 cargo 包名（小写连字符；空/数字开头兜底） */
export function sanitizePackageName(name: string): string {
  let s = String(name ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-+|-+$/g, '')
  if (!s) s = 'ch32-project'
  // Cargo 禁止二进制目标与构建目录重名。
  if (/^[0-9]/.test(s) || ['build', 'deps', 'examples', 'incremental'].includes(s)) s = `app-${s}`
  return s
}

/** 按整数输出带下划线分组的 Rust 数值字面量。 */
export function fmtInteger(value: number): string {
  return Math.round(value)
    .toString()
    .replace(/\B(?=(\d{3})+(?!\d))/g, '_')
}

/** 将以 Hz 为单位的频率写成 Rust 整数字面量。 */
export const fmtHz = fmtInteger

/** MHz 数值 → 整数或小数（48 → '48MHz'，10.6667 → '10.67MHz'） */
export function fmtMhz(mhz: number): string {
  if (!Number.isFinite(mhz)) return '0MHz'
  if (Number.isInteger(mhz)) return `${mhz}MHz`
  return `${parseFloat(mhz.toFixed(2))}MHz`
}

/** 外设实例 id → Rust 类型名（USART1 → Usart1，ADC1 → Adc1） */
export function typeNameOf(id: string): string {
  return id.charAt(0).toUpperCase() + id.slice(1).toLowerCase()
}

/** 配置模型 pull → ch32-hal 枚举变体名 */
export function pullVariant(pull: string | undefined): 'Up' | 'Down' | 'None' {
  if (pull === 'UP') return 'Up'
  if (pull === 'DOWN') return 'Down'
  return 'None'
}

/** 引脚单例参数类型（PD6 → hal::Peri<'static, hal::peripherals::PD6>） */
export function periType(pin: string): string {
  return `hal::Peri<'static, hal::peripherals::${pin}>`
}

/** 数据层 DMA 请求 → DMA 通道外设名（USART1_TX → DMA1_CH4）；缺映射返回 null */
export function dmaChannelPeriph(data: DeviceData, request: string): string | null {
  const e = data.dma?.requests.find((r) => r.request === request)
  return e ? `DMA1_CH${e.channel}` : null
}
