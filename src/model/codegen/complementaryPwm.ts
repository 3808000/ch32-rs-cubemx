// complementary_pwm.rs 渲染（M21.3）：高级定时器互补 PWM（driver='timer' + opMode='complementary'）。
// 仅消费 resolveComplementaryPwm 的校验后计划：任意通道组合、remap、死区 ticks 与各通道比较值；
// 生成顺序对齐锁定 HAL：一次 set_dead_time → 全部 set_duty → 触发 UG 装载预装载 → 全部 enable。
import type { DeviceData, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { enabledUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { resolveComplementaryPwm } from '@/model/peripherals/complementaryPwm'
import type { PeriModule } from './derive'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { render } from './render'
import { fmtHz, periType, typeNameOf } from './util'
import { COMPLEMENTARY_PWM_TPL } from './templates/complementaryPwmRs'

function complementaryInstanceOf(config: ProjectConfig, usage: PeripheralUsage, data: DeviceData) {
  const desc = findPeripheralDescriptor(data.peripherals, usage.id)
  if (!desc) return null
  const { plan } = resolveComplementaryPwm(config, data, desc, usage)
  if (!plan) return null

  const { remap, frequencyHz, deadTimeTicks, actualDeadTimeNs, channels } = plan
  const models = channels.map(({ channel, main, complementary, compare }) => ({
    channel, compare, mainPin: main, compPin: complementary,
    variant: `Ch${channel}`, mainIdent: `ch${channel}`, compIdent: `ch${channel}n`,
  }))

  // ComplementaryPwm::new 的 7 个可选引脚槽位：ch1/ch1n/ch2/ch2n/ch3/ch3n/ch4
  const slots = ['None', 'None', 'None', 'None', 'None', 'None', 'None']
  for (const ch of models) {
    slots[(ch.channel - 1) * 2] = `Some(${ch.mainIdent})`
    slots[(ch.channel - 1) * 2 + 1] = `Some(${ch.compIdent})`
  }

  const typeName = typeNameOf(desc.id)
  const paramParts = [`peri: ${periType(desc.id)}`]
  const callPins: string[] = []
  for (const ch of models) {
    paramParts.push(`${ch.mainIdent}: ${periType(ch.mainPin)}`, `${ch.compIdent}: ${periType(ch.compPin)}`)
    callPins.push(ch.mainPin, ch.compPin)
  }
  const pinDesc = models.map((c) => `CH${c.channel}=${c.mainPin}/${c.compPin}`).join(' ')
  return {
    id: desc.id,
    typeName,
    initFn: `init_${desc.id.toLowerCase()}`,
    params: paramParts.join(', '),
    clockDesc: `${desc.clockSource}，${fmtHz(plan.clock)} Hz`,
    frequencyHz: fmtHz(frequencyHz),
    deadTimeTicks,
    remap,
    slots,
    channels: models,
    paramDesc: `${pinDesc}，remap ${remap}，${fmtHz(frequencyHz)} Hz，死区 ${deadTimeTicks} ticks（约 ${Number(actualDeadTimeNs.toFixed(3))} ns）`,
    callArgs: [`p.${desc.id}`, ...callPins.map((pin) => `p.${pin}`)].join(', '),
  }
}

/** src/generated/complementary_pwm.rs：每个启用的互补 PWM 实例一个类型别名与初始化函数。 */
export function renderComplementaryPwm(
  config: ProjectConfig,
  usages: PeripheralUsage[],
  data: DeviceData,
  base = '',
): PeriModule | null {
  const instances = enabledUsage(usages, 'onChip')
    .map((u) => complementaryInstanceOf(config, u, data))
    .filter(i => i !== null)
  if (instances.length === 0) return null

  const content = render(COMPLEMENTARY_PWM_TPL, { instances })
  return {
    file: { path: `${base}src/generated/complementary_pwm.rs`, content },
    module: 'complementary_pwm',
    fields: instances.map((i) => ({
      name: i.id.toLowerCase(),
      type: `complementary_pwm::${i.typeName}`,
      call: `complementary_pwm::${i.initFn}(${i.callArgs})`,
    })),
    irqs: [],
  }
}

/**
 * 互补 PWM 生成插件（注册进 CH32 定时器插件组）。
 * 阻断错误由 resolveComplementaryPwm / 统一冲突层给出，render 内部复核计划真值。
 */
export const COMPLEMENTARY_PWM_PLUGIN: PeripheralCodegenPlugin = {
  enabled: () => true,
  render: (ctx) => contributePeripheralModule(renderComplementaryPwm(ctx.config, ctx.usages, ctx.data, ctx.base)),
}
