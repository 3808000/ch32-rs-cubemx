// ch32-hal 外设生成插件注册表（M20.2）：固定 USART/SPI/I2C/ADC 顺序，调现有 renderer。
// 单核与 H417 v3f 共用 renderCoreGenerated → 同一注册表；v5f 独立时钟路径不经过此表。
// validate 产出缺引脚诊断（按 usage 启用判定，不因 selection 关闭）；
// embassy 异步 DMA 缺图/IRQ/DMAMUX 容量全局检查仍在 derive.asyncGenerationErrors，排在其后。
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { usartMissingPinErrors, spiMissingPinErrors, i2cMissingPinErrors } from './derive'
import { renderUsart } from './usart'
import { renderSpi } from './spi'
import { renderI2c } from './i2c'
import { renderAdc } from './adc'
import { renderIwdg } from './iwdg'

export const CH32_PERIPHERAL_PLUGINS: readonly PeripheralCodegenPlugin[] = [
  {
    enabled: (ctx) => ctx.selection.usart,
    validate: (ctx) => usartMissingPinErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderUsart(ctx.config, ctx.usages, ctx.embassy, ctx.data, ctx.base)),
  },
  {
    enabled: (ctx) => ctx.selection.spi,
    validate: (ctx) => spiMissingPinErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderSpi(ctx.config, ctx.usages, ctx.embassy, ctx.data, ctx.base)),
  },
  {
    enabled: (ctx) => ctx.selection.i2c,
    validate: (ctx) => i2cMissingPinErrors(ctx.usages),
    render: (ctx) => contributePeripheralModule(renderI2c(ctx.config, ctx.usages, ctx.embassy, ctx.data, ctx.base)),
  },
  {
    enabled: (ctx) => ctx.selection.adc,
    render: (ctx) => contributePeripheralModule(renderAdc(ctx.config, ctx.usages, ctx.data, ctx.base)),
  },
  {
    // 片内外设由器件描述和工程启停决定，参数错误已在生成前拦截。
    enabled: () => true,
    render: (ctx) => contributePeripheralModule(renderIwdg(ctx.usages, ctx.data, ctx.base)),
  },
]
