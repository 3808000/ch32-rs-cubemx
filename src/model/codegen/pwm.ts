// pwm.rs 渲染（M21）：SimplePwm 单/多通道初始化（按描述 driver='pwm' 激活）。
// HAL 真值（ch32-hal a0863eb，docs/HAL_API_NOTES.md §23）：
// - PwmPin::new_chN::<REMAP>(pin) 构造内部完成 AF 推挽（Speed::High）配置；
// - SimplePwm::new(peri, ch1..ch4 Option, Hertz(freq), CountingMode::EdgeAlignedUp)
//   按 period_registers floor 公式写 PSC/ATRLR 并启动计数；
// - set_duty(Channel::ChN, ccr) 上界 get_max_duty()=ARR+1，enable(Channel::ChN) 开启输出。
// 渲染前逐实例复核引脚/remap 真值与参数合法性（pwmIssues 同源公式），不满足即不产出，
// 绝不输出假 HAL。配置期错误由统一 conflict 注册（pwmIssues）在 generateProject 前阻断。
import type { DeviceData, ProjectConfig } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { enabledUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import type { PeripheralDescriptor } from '@/model/peripherals/descriptor'
import { PWM_DRIVER, fmtFreqHz, pwmDutyCompare, pwmRegisters, pwmTimerClockHz } from '@/model/peripherals/pwm'
import { remapValuesFor } from '@/model/device'
import { CH32_EMBASSY_TIME_DRIVER, resolveHalBackend } from '@/model/halBackend'
import type { PeriModule } from './derive'
import type { PeripheralCodegenPlugin } from './peripheralPlugins'
import { contributePeripheralModule } from './peripheralPlugins'
import { render } from './render'
import { fmtHz, periType, typeNameOf } from './util'

/** 通道角色 → HAL 构造/枚举名（仅 ch1..ch4，SimplePwm 支持的通道集）。 */
const CHANNEL_OF_ROLE: Record<string, { ident: string; variant: string; ctor: string; index: number }> = {
  ch1: { ident: 'ch1', variant: 'Ch1', ctor: 'new_ch1', index: 0 },
  ch2: { ident: 'ch2', variant: 'Ch2', ctor: 'new_ch2', index: 1 },
  ch3: { ident: 'ch3', variant: 'Ch3', ctor: 'new_ch3', index: 2 },
  ch4: { ident: 'ch4', variant: 'Ch4', ctor: 'new_ch4', index: 3 },
}

interface PwmChannelModel {
  ident: string
  variant: string
  ctor: string
  pin: string
  remapSyntax: string
  duty: number
}

interface PwmInstanceModel {
  id: string
  typeName: string
  initFn: string
  params: string
  channels: PwmChannelModel[]
  chArgs: string
  freq: string
  clockDesc: string
  paramDesc: string
}

/** 单实例建模：引脚/remap 真值 + 参数合法 + floor 公式可表示，任一不满足返回 null。 */
function pwmInstanceOf(
  config: ProjectConfig,
  usage: PeripheralUsage,
  desc: PeripheralDescriptor,
  data: DeviceData,
): PwmInstanceModel | null {
  // embassy 时基占用（time-driver-tim2）：与 pwmIssues 同一诊断口径，被占定时器不渲染
  if (
    (config.features?.embassy ?? false)
    && desc.id === CH32_EMBASSY_TIME_DRIVER
    && resolveHalBackend(config, data) === 'ch32-hal'
  ) return null
  // 通道角色必须是 SimplePwm 支持的 ch1..ch4（其它角色诚实不渲染）
  const roles = desc.coreRoles
  if (roles.length === 0 || roles.some((r) => !CHANNEL_OF_ROLE[r])) return null
  if (new Set(roles).size !== roles.length) return null

  const remap = usage.remap ?? 0
  const row = desc.remaps.find((r) => r.remap === remap)
  if (!row) return null
  // per_pin_af（H4）构造无 REMAP const 泛型（cfg(not(afio_h4))），与 usart 同一处理
  const perPinAf = data.chip.remapModel === 'per_pin_af'

  const freq = Number(usage.params.frequencyHz)
  const dutyPercent = Number(usage.params.dutyPercent)
  if (!Number.isInteger(freq) || freq < 1) return null
  if (!Number.isFinite(dutyPercent) || dutyPercent < 0 || dutyPercent > 100) return null
  const clockHz = pwmTimerClockHz(config, data, desc.clockSource)
  if (clockHz === null) return null
  const regs = pwmRegisters(clockHz, freq, desc.timerBits ?? 16)
  if (regs === null) return null
  const duty = pwmDutyCompare(dutyPercent, regs.maxDuty)

  const channels: PwmChannelModel[] = []
  for (const role of roles) {
    const ch = CHANNEL_OF_ROLE[role]
    const pin = usage.pins.find((p) => p.role === role)?.pin
    if (!pin || row.roles[role] !== pin) return null
    const signal = `${desc.id}_${role.toUpperCase()}`
    // remap.json 真值：该引脚承载该信号的档位必须包含当前 remap
    if (!remapValuesFor(data, pin, signal).includes(remap)) return null
    // 用户锁定的引脚 remap 与实例档位一致
    const locked = (config.pins ?? []).find((a) => a.pin === pin)?.remap
    if (locked !== undefined && locked !== remap) return null
    channels.push({
      ident: ch.ident,
      variant: ch.variant,
      ctor: ch.ctor,
      pin,
      remapSyntax: perPinAf ? '' : `::<${remap}>`,
      duty,
    })
  }

  const slots: string[] = ['None', 'None', 'None', 'None']
  for (const role of roles) slots[CHANNEL_OF_ROLE[role].index] = `Some(${CHANNEL_OF_ROLE[role].ident})`
  const typeName = typeNameOf(desc.id)
  const initFn = `init_${desc.id.toLowerCase()}`
  const params = [`peri: ${periType(desc.id)}`, ...channels.map((c) => `${c.ident}: ${periType(c.pin)}`)].join(', ')
  const clockDesc = `${desc.clockSource ?? 'APB1_TIMER'} ${fmtFreqHz(clockHz)}`
  const paramDesc = `${fmtHz(freq)} Hz，占空比 ${dutyPercent}%（比较值 ${duty}/${regs.maxDuty}），remap ${remap}：${channels.map((c) => `${c.variant}=${c.pin}`).join(' ')}`
  return {
    id: desc.id,
    typeName,
    initFn,
    params,
    channels,
    chArgs: slots.join(', '),
    freq: fmtHz(freq),
    clockDesc,
    paramDesc,
  }
}

// src/generated/pwm.rs（SimplePwm 类型别名与初始化函数）。
// 模板内置于本模块（生成物仅 PWM 使用）；EJS 约定与 templates/ 一致：
// 动态插值 <%- %>，if/forEach 结束标签 -%> 修剪空行。
const PWM_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件

use ch32_hal as hal;

<% instances.forEach(function(u){ -%>
/// <%- u.id %> PWM 驱动类型（SimplePwm，计数时钟 <%- u.clockDesc %>）
pub type <%- u.typeName %> = hal::timer::simple_pwm::SimplePwm<'static, hal::peripherals::<%- u.id %>>;

/// 初始化 <%- u.id %> PWM（<%- u.paramDesc %>）
/// PwmPin 构造内部完成 AF 推挽配置；SimplePwm::new 按 floor 公式写 PSC/ARR 并启动计数。
/// 占空比比较值按 get_max_duty()=ARR+1 换算，应用可再调用 set_duty 调整。
pub fn <%- u.initFn %>(<%- u.params %>) -> <%- u.typeName %> {
<% u.channels.forEach(function(c){ -%>
    let <%- c.ident %> = hal::timer::simple_pwm::PwmPin::<%- c.ctor %><%- c.remapSyntax %>(<%- c.ident %>);
<% }) -%>
    let mut pwm = hal::timer::simple_pwm::SimplePwm::new(
        peri,
        <%- u.chArgs %>,
        hal::time::Hertz(<%- u.freq %>),
        hal::timer::low_level::CountingMode::EdgeAlignedUp,
    );
<% u.channels.forEach(function(c){ -%>
    pwm.set_duty(hal::timer::Channel::<%- c.variant %>, <%- c.duty %>);
    pwm.enable(hal::timer::Channel::<%- c.variant %>);
<% }) -%>
    pwm
}
<% }) -%>
`

export function renderPwm(config: ProjectConfig, usages: PeripheralUsage[], data: DeviceData, base = ''): PeriModule | null {
  const instances = enabledUsage(usages, 'onChip')
    .map((u) => ({ u, desc: findPeripheralDescriptor(data.peripherals, u.id) }))
    .filter(({ desc }) => desc?.driver === PWM_DRIVER)
    .map(({ u, desc }) => pwmInstanceOf(config, u, desc!, data))
    .filter((i): i is PwmInstanceModel => i !== null)
  if (instances.length === 0) return null

  const content = render(PWM_TPL, { instances })
  return {
    file: { path: `${base}src/generated/pwm.rs`, content },
    module: 'pwm',
    fields: instances.map((i) => ({
      name: i.id.toLowerCase(),
      type: `pwm::${i.typeName}`,
      call: `pwm::${i.initFn}(p.${i.id}${i.channels.map((c) => `, p.${c.pin}`).join('')})`,
    })),
    irqs: [],
  }
}

/**
 * PWM 生成插件（注册进 CH32_PERIPHERAL_PLUGINS，顺序由注册表决定）。
 * 与 IWDG 同一约定：片内实例由器件描述和工程启停决定，无独立 selection 开关；
 * 阻断错误经统一 conflict 注册（pwmIssues → checkConflicts）在 generateProject 前给出，
 * 此处不重复 validate；render 内部仍复核真值，非法配置不产出任何文件。
 */
export const PWM_PLUGIN: PeripheralCodegenPlugin = {
  enabled: () => true,
  render: (ctx) => contributePeripheralModule(renderPwm(ctx.config, ctx.usages, ctx.data, ctx.base)),
}
