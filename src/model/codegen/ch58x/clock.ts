// clock.rs 渲染：ch58x-hal 时钟配方（预设方法或显式 ClockSrc::PLL(div)）。
// 32K 低频域保持 LSI 缺省（无 LSE UI 建模；BLE 的 LSE 入口已随官方 BLE 支持移除）。
import type { ClockPlan } from './derive'
import { render } from '../render'
import { fmtMhz } from '../util'
import * as T from './templates'

export function renderClock(plan: ClockPlan) {
  const content = render(T.CLOCK_RS_TPL, {
    presetConst: plan.presetConst ?? null,
    presetLabel: plan.presetLabel ?? '',
    div: plan.div ?? 0,
    sysclk: fmtMhz(plan.sysclkMhz),
  })
  return { path: 'src/generated/clock.rs', content }
}