// iwdg.rs 渲染：独立看门狗初始化（按描述 driver='iwdg' 激活）。
// 构造仅配置超时（HAL new 超范围会 panic，非法值已由通用参数规则在 renderer 前阻断）；
// unleash()/pet() 由应用调用，本模块不生成硬件喂狗模板。资源 p.IWDG 只消费一次。
import type { DeviceData } from '@/model/types'
import type { PeripheralUsage } from '@/model/peripherals'
import { enabledUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import type { PeriModule } from './derive'
import { render } from './render'
import { fmtHz, typeNameOf } from './util'
import * as T from './templates'

export function renderIwdg(usages: PeripheralUsage[], data: DeviceData, base = ''): PeriModule | null {
  const instances = enabledUsage(usages, 'onChip')
    .map((u) => ({ u, desc: findPeripheralDescriptor(data.peripherals, u.id) }))
    .filter(({ desc }) => desc?.driver === 'iwdg')
    .map(({ u, desc }) => {
      const timeoutUs = Number(u.params.timeoutUs)
      return {
        id: u.id,
        typeName: typeNameOf(u.id),
        initFn: `init_${u.id.toLowerCase()}`,
        timeoutUs: fmtHz(timeoutUs),
        timeoutDesc: `${fmtHz(timeoutUs)} µs`,
        clockSource: desc?.clockSource ?? 'LSI',
      }
    })
  if (instances.length === 0) return null

  const content = render(T.IWDG_TPL, { instances })
  return {
    file: { path: `${base}src/generated/iwdg.rs`, content },
    module: 'iwdg',
    fields: instances.map((i) => ({
      name: i.id.toLowerCase(),
      type: `iwdg::${i.typeName}`,
      call: `iwdg::${i.initFn}(p.${i.id})`,
    })),
    irqs: [],
  }
}
