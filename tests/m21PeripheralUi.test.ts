// M21：AF 片内实例（timer/RCC 等以 remaps+coreRoles 声明的 onChip 条目）的通用界面接线。
// 断言只依赖能力（pinModel / categoryKey / categoryLabel / coreRoles），不出现芯片名或实例名分支。
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, h } from 'vue'
import type { SetupContext } from 'vue'
import { renderToString } from '@vue/server-renderer'
import type { ChipData, ClockData, DeviceData, PeripheralsData, ProjectConfig, RemapEntry } from '@/model/types'
import { getDeviceData } from '@/model/device'
import { findPeripheralDescriptor, planActivationPins, type PeripheralDescriptor } from '@/model/peripherals/descriptor'
import { peripheralCategoryLabel } from '@/components/peripherals/labels'

// 分类推导消费 listPeripheralDescriptors；需要时用可控描述替换，覆盖模型新增分类（timers）的情况。
// 未设置覆盖时走真实数据（卡片接线测试按真实芯片数据推导）。
const descriptorOverride: { value: PeripheralDescriptor[] | null } = { value: null }
vi.mock('@/model/peripherals/descriptor', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model/peripherals/descriptor')>()
  return {
    ...actual,
    listPeripheralDescriptors: (data: PeripheralsData) =>
      descriptorOverride.value ?? actual.listPeripheralDescriptors(data),
  }
})

// 读数由 model.peripheralReadouts 提供（签名固定）；IWDG 注入固定行验证接线，其余走真实实现。
vi.mock('@/model/peripherals/readouts', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/model/peripherals/readouts')>()
  return {
    ...actual,
    peripheralReadouts: (config: ProjectConfig, data: DeviceData, id: string) =>
      id === 'IWDG'
        ? [{ label: '实际频率', value: '1 kHz' }, { label: '时钟域', value: 'LSI' }]
        : actual.peripheralReadouts(config, data, id),
  }
})

const { derivePeriCategories } = await import('@/components/PeripheralList.vue')
const { default: PeripheralConfigCard } = await import('@/components/PeripheralConfigCard.vue')
const { default: ReadoutList } = await import('@/components/peripherals/ReadoutList.vue')
const { useProjectStore } = await import('@/controllers/project')

// 分类键在建描述类型上会随模型扩展（模型新增 timers 等），测试用宽松覆盖类型保持前向兼容。
type DescriptorOverrides = Omit<Partial<PeripheralDescriptor>, 'categoryKey'> & {
  id: string
  categoryKey?: string
}

function descriptor(over: DescriptorOverrides): PeripheralDescriptor {
  return {
    kind: 'onChip',
    categoryLabel: 'Timers',
    remaps: [],
    params: {},
    channels: [],
    modes: [],
    coreRoles: [],
    pinModel: 'none',
    categoryKey: 'system',
    ...over,
  } as unknown as PeripheralDescriptor
}

function device(peripherals: Partial<PeripheralsData> = {}, remap: RemapEntry[] = []): DeviceData {
  return {
    chip: {} as ChipData,
    remap: { chip: 'TEST', entries: remap },
    exti: { entries: [] },
    clock: {} as ClockData,
    peripherals: { chip: 'TEST', usart: [], spi: [], i2c: [], adc: [], ...peripherals },
    interrupts: { irqs: [] },
  }
}

beforeEach(() => {
  descriptorOverride.value = null
})

describe('planActivationPins（model 真实入口）：onChip AF 与 USART/SPI/I2C 同路径', () => {
  const v203 = getDeviceData('CH32V203C8T6')
  const descOf = (id: string): PeripheralDescriptor => {
    const desc = findPeripheralDescriptor(v203.peripherals, id)
    if (!desc) throw new Error(`缺少描述 ${id}`)
    return desc
  }

  it('TIM2/RCC 由真实描述（remaps + coreRoles）产出信号名，视图层不做类别判断', () => {
    const tim2 = descOf('TIM2')
    expect(tim2.pinModel).toBe('af')
    expect(planActivationPins(tim2.kind, tim2.id, tim2.remaps[0].roles, tim2.coreRoles)).toEqual([
      { role: 'ch1', pin: 'PA0', signal: 'TIM2_CH1' },
    ])

    const rcc = descOf('RCC')
    expect(rcc.pinModel).toBe('af')
    expect(planActivationPins(rcc.kind, rcc.id, rcc.remaps[0].roles, rcc.coreRoles)).toEqual([
      { role: 'mco', pin: 'PA8', signal: 'RCC_MCO' },
    ])
  })

  it('无引脚片内实例按真实输入约束（IWDG：无 remaps、coreRoles 为空）产出空表', () => {
    const iwdg = descOf('IWDG')
    expect(iwdg.remaps).toEqual([])
    expect(iwdg.coreRoles).toEqual([])
    expect(planActivationPins(iwdg.kind, iwdg.id, {}, iwdg.coreRoles)).toEqual([])
    // ADC 无 AF remap 角色，同样不分配
    const adc = descOf('ADC1')
    expect(planActivationPins(adc.kind, adc.id, {}, adc.coreRoles)).toEqual([])
  })

  it('角色表缺该角色时不产出（model 只看 roles 输入）', () => {
    const tim2 = descOf('TIM2')
    expect(planActivationPins(tim2.kind, tim2.id, {}, tim2.coreRoles)).toEqual([])
    expect(planActivationPins(tim2.kind, tim2.id, { ch1: 'PA0' }, ['ch2'])).toEqual([])
  })
})

describe('derivePeriCategories：按描述的 categoryKey/categoryLabel 归类', () => {
  beforeEach(() => {
    descriptorOverride.value = []
  })

  it('categoryKey=timers 的 AF 片内实例进入 Timers，不被并入 System', () => {
    descriptorOverride.value!.push(
      descriptor({ id: 'TIM2', categoryLabel: 'Timers', categoryKey: 'timers', pinModel: 'af' }),
      descriptor({ id: 'IWDG', categoryLabel: 'System', categoryKey: 'system' }),
    )
    const cats = derivePeriCategories(device({}, [
      { pin: 'PC6', signal: 'TIM3_CH1', remap: 0 },
    ]))
    expect(cats.map((c) => c.key)).toEqual(['timers', 'system'])
    // 描述条目与 remap 推导的仅展示实例合并，且按实例名排序（保持 M20 以前顺序）
    expect(cats[0]).toEqual({ key: 'timers', label: 'Timers', ids: ['TIM2', 'TIM3'] })
    expect(cats[1]).toEqual({ key: 'system', label: 'System', ids: ['IWDG'] })
  })

  it('V203 真实数据：配置型 TIM1/TIM2 与既有仅展示定时器合并，原排序不变（不落 System）', () => {
    descriptorOverride.value = null // 走真实描述：TIM2 由 peripherals.json 的 categoryKey=timers 声明
    const cats = derivePeriCategories(getDeviceData('CH32V203C8T6'))
    const timers = cats.find((c) => c.key === 'timers')
    const system = cats.find((c) => c.key === 'system')
    expect(timers?.label).toBe('Timers')
    // TIM1/TIM2 来自描述（categoryKey=timers），TIM3/TIM4 来自 remap 信号推导；合并后按实例名排序（M20 以前顺序）
    expect(timers?.ids).toEqual(['TIM1', 'TIM2', 'TIM3', 'TIM4'])
    expect(system?.ids).toEqual(['IWDG', 'RCC'])
    expect(system?.ids).not.toContain('TIM2')
  })

  it('未知 categoryKey 仍展示（标签取描述），不丢实例', () => {
    descriptorOverride.value!.push(descriptor({ id: 'X1', categoryLabel: 'Crypto', categoryKey: 'crypto' }))
    const cats = derivePeriCategories(device())
    expect(cats).toEqual([{ key: 'crypto', label: 'Crypto', ids: ['X1'] }])
  })

  it('既有分类顺序与 BLE Wireless 入口保持（connectivity → wireless → analog → timers → system）', () => {
    descriptorOverride.value!.push(
      descriptor({ id: 'USART1', kind: 'usart', categoryLabel: 'Connectivity', categoryKey: 'connectivity', pinModel: 'af' }),
      descriptor({ id: 'ADC1', kind: 'adc', categoryLabel: 'Analog', categoryKey: 'analog', pinModel: 'analog' }),
      descriptor({ id: 'TIM2', categoryLabel: 'Timers', categoryKey: 'timers', pinModel: 'af' }),
      descriptor({ id: 'IWDG', categoryLabel: 'System', categoryKey: 'system' }),
    )
    const cats = derivePeriCategories(
      device({ ble: { instance: 'BLE', category: 'Wireless', roles: ['peripheral'], interrupts: [] } }),
    )
    expect(cats.map((c) => c.key)).toEqual(['connectivity', 'wireless', 'analog', 'timers', 'system'])
  })
})

describe('peripheralCategoryLabel：卡片/工作区分类标签', () => {
  it('描述优先；仅展示实例按 id 类别回退', () => {
    expect(peripheralCategoryLabel(descriptor({ id: 'TIM2', categoryLabel: 'Timers' }), 'TIM2')).toBe('Timers')
    expect(peripheralCategoryLabel(null, 'TIM3')).toBe('Timers')
    expect(peripheralCategoryLabel(null, 'RCC')).toBe('System')
  })
})

describe('ReadoutList：只读运行读数展示', () => {
  it('逐行渲染 label/value（值由模型给出，组件不做计算）', async () => {
    const app = createSSRApp(ReadoutList, {
      rows: [
        { label: '实际频率', value: '1 kHz' },
        { label: '占空比', value: '25 %' },
        { label: '时钟域', value: 'APB1_TIMER' },
      ],
    })
    const html = await renderToString(app)
    expect(html).toContain('运行读数')
    expect(html).toContain('实际频率')
    expect(html).toContain('1 kHz')
    expect(html).toContain('25 %')
    expect(html).toContain('APB1_TIMER')
  })
})

/** 轻量 DOM 桩：SSR 下渲染为普通标签，避免依赖 Element Plus 运行时。 */
function stub(tag: string) {
  return {
    inheritAttrs: false,
    setup(_props: unknown, { slots }: SetupContext) {
      return () => h(tag, {}, slots.default ? slots.default() : [])
    },
  }
}

describe('PeripheralConfigCard：参数区旁接线只读读数', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
  })

  it('模型给出读数时在卡片内渲染运行读数区', async () => {
    const pinia = createPinia()
    const store = useProjectStore(pinia)
    store.switchDevice('CH32V203C8T6')

    const app = createSSRApp(PeripheralConfigCard, { id: 'IWDG' })
    app.use(pinia)
    for (const tag of ['el-input', 'el-select', 'el-option', 'el-switch', 'el-input-number', 'el-alert', 'el-tag']) {
      app.component(tag, stub('span'))
    }
    const html = await renderToString(app)
    expect(html).toContain('pc-readouts')
    expect(html).toContain('实际频率')
    expect(html).toContain('1 kHz')
    expect(html).toContain('时钟域')
    // 既有片内实例行为保持：参数区与时钟源提示仍在
    expect(html).toContain('Parameter Settings')
    expect(html).toContain('LSI')
  })

  it('AF 片内实例（真实数据）：AF 分配即启用，Remap 面板 + 读数区同时可用', async () => {
    const pinia = createPinia()
    const store = useProjectStore(pinia)
    store.switchDevice('CH32V203C8T6')
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })

    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2' })
    app.use(pinia)
    for (const tag of ['el-input', 'el-select', 'el-option', 'el-switch', 'el-input-number', 'el-alert', 'el-tag']) {
      app.component(tag, stub('span'))
    }
    const html = await renderToString(app)
    // 分类来自描述（数据 categoryKey=timers），不按实例名在组件里分流
    expect(html).toContain('Timers')
    // AF 引脚状态行由描述 coreRoles 得出
    expect(html).toContain('CH1')
    expect(html).toContain('PA0')
    // 只读读数：实际频率 / 占空比 / 时钟域
    expect(html).toContain('pc-readouts')
    expect(html).toContain('实际频率')
    expect(html).toContain('占空比')
    expect(html).toContain('时钟域')
    expect(html).toContain('APB1_TIMER')
  })

  it('模型未给出读数时（无能力）不出现运行读数区', async () => {
    const pinia = createPinia()
    const store = useProjectStore(pinia)
    store.switchDevice('CH32V203C8T6')

    const app = createSSRApp(PeripheralConfigCard, { id: 'USART1' })
    app.use(pinia)
    for (const tag of ['el-input', 'el-select', 'el-option', 'el-switch', 'el-input-number', 'el-alert', 'el-tag']) {
      app.component(tag, stub('span'))
    }
    const html = await renderToString(app)
    expect(html).not.toContain('pc-readouts')
  })
})