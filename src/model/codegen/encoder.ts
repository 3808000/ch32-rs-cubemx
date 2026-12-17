// encoder.rs 渲染（M21.3）：定时器正交编码器模式（driver='timer' + opMode='encoder'）。
// 使用 HAL 低层 Timer + 16 位满量程 + TI1/TI2 直连非反相；GPIO 输入由驱动结构体持有所有权；
// 中断与 NVIC 独立，不生成 ISR/mod.rs bind_interrupts。阻断诊断由模型 resolveEncoder 负责。
import type { DeviceData, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { enabledUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { resolveEncoder } from '@/model/peripherals/encoder'
import type { PeriModule } from './derive'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { render } from './render'
import { typeNameOf } from './util'
import { ENCODER_TPL } from './templates/encoderRs'

interface EncoderModel {
  id: string
  typeName: string
  initFn: string
  remapSetter: string
  remap: number
  ch1: string
  ch2: string
  filter: number
  pull: 'None' | 'Up' | 'Down'
  pinDesc: string
}

function encoderInstanceOf(
  config: ProjectConfig,
  usage: PeripheralUsage,
  data: DeviceData,
): EncoderModel | null {
  const desc = findPeripheralDescriptor(data.peripherals, usage.id)
  if (!desc || desc.driver !== 'timer') return null
  const { plan } = resolveEncoder(config, data, desc, usage)
  if (!plan) return null
  const { ch1, ch2, remap, pull, filter } = plan
  const typeName = typeNameOf(desc.id)
  const pinDesc = `CH1=${ch1} CH2=${ch2} remap ${remap}`
  return {
    id: desc.id,
    typeName,
    initFn: `init_${desc.id.toLowerCase()}`,
    remapSetter: `set_${desc.id.toLowerCase()}_rm`,
    remap,
    ch1,
    ch2,
    filter,
    pull,
    pinDesc,
  }
}

/** src/generated/encoder.rs：每个启用的编码器实例一个低层 Timer 包装与初始化函数。 */
export function renderEncoder(
  config: ProjectConfig,
  usages: PeripheralUsage[],
  data: DeviceData,
  base = '',
): PeriModule | null {
  const instances = enabledUsage(usages, 'onChip')
    .map((u) => encoderInstanceOf(config, u, data))
    .filter((i): i is EncoderModel => i !== null)
  if (instances.length === 0) return null

  const content = render(ENCODER_TPL, { instances })
  return {
    file: { path: `${base}src/generated/encoder.rs`, content },
    module: 'encoder',
    fields: instances.map((i) => ({
      name: i.id.toLowerCase(),
      type: `encoder::${i.typeName}`,
      call: `encoder::${i.initFn}(p.${i.id}, p.${i.ch1}, p.${i.ch2})`,
    })),
    irqs: [],
  }
}

/**
 * 定时器编码器生成插件（注册进 CH32 定时器插件组）。
 * 与 PWM/更新中断同一约定：片内实例由器件描述与 opMode 决定，无独立 selection 开关；
 * 阻断错误由统一冲突规则在生成前给出，render 内部仍复核真值。
 */
export const ENCODER_PLUGIN: PeripheralCodegenPlugin = {
  enabled: () => true,
  render: (ctx) => contributePeripheralModule(renderEncoder(ctx.config, ctx.usages, ctx.data, ctx.base)),
}
