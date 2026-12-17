// ch32-hal 外设生成插件注册表（M20.2）：固定 USART/SPI/I2C/ADC 顺序，调现有 renderer。
// 单核与 H417 v3f 共用 renderCoreGenerated → 同一注册表；v5f 独立时钟路径不经过此表。
// validate 产出缺引脚诊断（按 usage 启用判定，不因 selection 关闭）；
// embassy 异步 DMA 缺图/IRQ/DMAMUX 容量全局检查仍在 derive.asyncGenerationErrors，排在其后。
import type { OnChipDriver } from '@/model/peripherals/onChipDrivers'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { usartMissingPinErrors, spiMissingPinErrors, i2cMissingPinErrors } from './derive'
import { renderUsart } from './usart'
import { renderSpi } from './spi'
import { renderI2c } from './i2c'
import { renderAdc } from './adc'
import { renderIwdg } from './iwdg'
import { TIMER_UPDATE_PLUGIN } from './timer'
import { ENCODER_PLUGIN } from './encoder'
import { COMPLEMENTARY_PWM_PLUGIN } from './complementaryPwm'
import { PWM_PLUGIN } from './pwm'
import { MCO_PLUGIN } from './mco'

const onChipPlugins = {
  iwdg: {
    enabled: () => true,
    render: (ctx) => contributePeripheralModule(renderIwdg(ctx.usages, ctx.data, ctx.base)),
  },
  timer: [PWM_PLUGIN, COMPLEMENTARY_PWM_PLUGIN, TIMER_UPDATE_PLUGIN, ENCODER_PLUGIN],
  mco: MCO_PLUGIN,
} satisfies Record<OnChipDriver, PeripheralCodegenPlugin | PeripheralCodegenPlugin[]>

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
  ...Object.values(onChipPlugins).flat(),
]
