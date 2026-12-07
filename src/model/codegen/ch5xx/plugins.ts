// ch5xx-hal 外设生成插件（M20.2）：USART/SPI/I2C/ADC 按固定顺序接入统一插件边界。
// 渲染仍复用既有 renderer（字段已是公共 name/type/call）；
// 各外设自身诊断下沉到 validate（与 selection 无关），BLE 作为独立插件组保持原诊断阶段。
import type { Conflict } from '@/model/types'
import { contributePeripheralModule, type PeripheralCodegenPlugin } from '../peripheralPlugins'
import { i2cErrors, spiErrors, usartErrors } from './derive'
import { renderUsart } from './usart'
import { renderSpi } from './spi'
import { renderI2c } from './i2c'
import { renderAdc } from './adc'
import { blePlanError, renderBle, type BlePlanResult } from './ble'

/** 常规外设插件（无状态，模块常量）：USART → SPI → I2C → ADC，渲染顺序与迁移前一致。 */
export const CH5XX_PERIPHERAL_PLUGINS: readonly PeripheralCodegenPlugin[] = [
  {
    enabled: (ctx) => ctx.selection.usart,
    validate: (ctx) => usartErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderUsart(ctx.usages)),
  },
  {
    enabled: (ctx) => ctx.selection.spi,
    validate: (ctx) => spiErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderSpi(ctx.config, ctx.usages)),
  },
  {
    enabled: (ctx) => ctx.selection.i2c,
    validate: (ctx) => i2cErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderI2c(ctx.usages)),
  },
  {
    enabled: (ctx) => ctx.selection.adc,
    render: (ctx) => contributePeripheralModule(renderAdc(ctx.usages)),
  },
]

/**
 * BLE 插件（独立组）：接收入口已计算的 plan（BLE 关闭传 null），无闭包缓存。
 * validate 检查能力与 plan；render 复用同一份 plan；notes 作为 warning 诊断贡献。
 * 文件顺序（ble/board/diag/entropy）与 mod.rs 模块顺序（board/diag/ble/entropy）分别保持。
 */
export function createCh5xxBlePlugin(planned: BlePlanResult | null): PeripheralCodegenPlugin {
  return {
    enabled: () => planned !== null,
    validate: ({ data }) => {
      if (!planned) return []
      const out: Conflict[] = []
      if (!data.peripherals.ble) {
        out.push({
          code: 'BLE_BACKEND_UNSUPPORTED',
          level: 'error',
          message: `${data.chip.chip} 未声明 BLE 能力，不能导出 BLE 工程`,
        })
      }
      const error = blePlanError(planned)
      if (error) out.push(error)
      return out
    },
    render: () => {
      if (!planned?.plan) return null
      const { files, notes } = renderBle(planned.plan)
      return {
        files,
        modules: ['board', 'diag', 'ble', 'entropy'],
        diagnostics: notes.map((message) => ({ level: 'warning', message })),
      }
    },
  }
}
