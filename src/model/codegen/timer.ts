// timer.rs 渲染（M21.3）：定时器周期更新中断（driver='timer' + opMode='update'）。
// 只生成纯 blocking 的 low_level Timer + Bctm UIF ISR，不创建 PWM、不重复创建 Timer。
// 中断向量使能/优先级由 NVIC（irq.rs）独立配置；绑定经插件 irqs 进入 mod.rs bind_interrupts。
import type { DeviceData, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { enabledUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { fmtFreqHz, isTimerUpdate } from '@/model/peripherals/timer'
import { resolveTimerUpdate } from '@/model/peripherals/timerUpdate'
import type { IrqBinding, PeriModule } from './derive'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { render } from './render'
import { fmtHz, periType, typeNameOf } from './util'
import { TIMER_TPL } from './templates/timerRs'

interface TimerUpdateModel {
  id: string
  typeName: string
  initFn: string
  staticName: string
  handlerType: string
  irq: string
  params: string
  frequencyHz: string
  clockDesc: string
  periodDesc: string
}

function timerUpdateInstanceOf(
  config: ProjectConfig,
  usage: PeripheralUsage,
  data: DeviceData,
): TimerUpdateModel | null {
  const desc = findPeripheralDescriptor(data.peripherals, usage.id)
  if (!desc || !isTimerUpdate(desc, usage.params)) return null
  const { plan } = resolveTimerUpdate(config, data, desc, usage)
  if (!plan) return null
  const { irq, frequency, clock, actualHz, prescaler, reload } = plan
  const typeName = typeNameOf(desc.id)
  return {
    id: desc.id,
    typeName,
    initFn: `init_${desc.id.toLowerCase()}`,
    staticName: `${desc.id.toUpperCase()}_UPDATES`,
    handlerType: `${typeName}UpdateHandler`,
    irq,
    params: `peri: ${periType(desc.id)}`,
    frequencyHz: fmtHz(frequency),
    clockDesc: `${desc.clockSource} ${fmtFreqHz(clock)}`,
    periodDesc: `目标 ${fmtFreqHz(frequency)}，实际 ${fmtFreqHz(actualHz)}，PSC ${prescaler} / ARR ${reload}`,
  }
}

/** src/generated/timer.rs：每个启用的定时器更新中断实例一个计数静态量、ISR 与驱动包装。 */
export function renderTimerUpdate(
  config: ProjectConfig,
  usages: PeripheralUsage[],
  data: DeviceData,
  base = '',
): PeriModule | null {
  const instances = enabledUsage(usages, 'onChip')
    .map((u) => timerUpdateInstanceOf(config, u, data))
    .filter((i): i is TimerUpdateModel => i !== null)
  if (instances.length === 0) return null

  const content = render(TIMER_TPL, { instances })
  const irqs: IrqBinding[] = instances.map((i) => ({
    irq: i.irq,
    handler: `timer::${i.handlerType}`,
  }))
  return {
    file: { path: `${base}src/generated/timer.rs`, content },
    module: 'timer',
    fields: instances.map((i) => ({
      name: i.id.toLowerCase(),
      type: `timer::${i.typeName}`,
      call: `timer::${i.initFn}(p.${i.id})`,
    })),
    irqs,
  }
}

/**
 * 定时器更新中断生成插件（注册进 CH32 外设插件表）。
 * 与 PWM/MCO 同一约定：片内实例由器件描述与工程模式决定，无独立 selection 开关；
 * 阻断错误由统一 conflict 规则在生成前给出，此处 render 内部仍复核真值。
 */
export const TIMER_UPDATE_PLUGIN: PeripheralCodegenPlugin = {
  enabled: () => true,
  render: (ctx) => contributePeripheralModule(renderTimerUpdate(ctx.config, ctx.usages, ctx.data, ctx.base)),
}
