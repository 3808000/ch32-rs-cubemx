// M21.3：TIM2 编码器模式 UI 交互回归（数据驱动，无芯片/实例硬编码）。
// 覆盖三模式切换、双通道整组确认/取消/撤回、同路由引脚不重复确认、无关 GPIO 与 NVIC 保持。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ElMessageBox } from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, effectScope } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { PERIPHERAL_COLLAPSE_KEY } from '@/components/PeripheralConfigCard.vue'
import { useHistory } from '@/components/common/useHistory'
import { setupStore, stubElement } from './timerUiFixture'

const { default: PeripheralConfigCard } = await import('@/components/PeripheralConfigCard.vue')

async function mountActiveCard(pinia: ReturnType<typeof createPinia>) {
  const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
  app.use(pinia)
  app.provide(PERIPHERAL_COLLAPSE_KEY, {})
  const switchMode = stubElement(app)
  const html = await renderToString(app)
  return { html, switchMode }
}

const okConfirm = 'confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TIM2 编码器模式：激活与三模式切换', () => {
  it('手工配齐两相后只切换模式，全局撤销和重做不改动引脚', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })
    store.setPinAssignment('PA1', 'AF', { function: 'TIM2_CH2', remap: 0 })
    store.setPeripheral('TIM2', { enabled: true, params: { opMode: 'pwm' } })
    const { switchMode } = await mountActiveCard(pinia)
    const scope = effectScope()
    const history = scope.run(useHistory)!
    try {
      const before = JSON.stringify(store.config)
      await switchMode('Encoder')
      expect(store.peripherals.TIM2.params.opMode).toBe('encoder')
      expect(history.undo()).toBe(true)
      expect(JSON.stringify(store.config)).toBe(before)
      expect(history.redo()).toBe(true)
      expect(store.peripherals.TIM2.params.opMode).toBe('encoder')
    } finally {
      scope.stop()
    }
  })

  it('PWM → Encoder：同时申请 PA1，不重复覆盖同路由 PA0，保留无关 GPIO 与撤回', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0, label: 'ENC_A' })
    store.setPinAssignment('PB0', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { opMode: 'pwm', frequencyHz: 1000, dutyPercent: 25 },
      remap: 0,
    })
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
    const { switchMode } = await mountActiveCard(pinia)
    await switchMode('Encoder')

    expect(confirm).not.toHaveBeenCalled()
    expect(store.assignmentOf('PA0')).toMatchObject({
      mode: 'AF', function: 'TIM2_CH1', remap: 0, label: 'ENC_A',
    })
    expect(store.assignmentOf('PA1')).toMatchObject({
      mode: 'AF', function: 'TIM2_CH2', remap: 0,
    })
    expect(store.assignmentOf('PB0')).toMatchObject({ mode: 'OUTPUT', label: 'LED' })
    expect(store.peripherals.TIM2).toMatchObject({
      enabled: true,
      remap: 0,
      params: { opMode: 'encoder', encoderPull: 'None', encoderFilter: 0 },
    })

    expect(store.undoPinOverwrite()).toBe('PA1')
    expect(store.assignmentOf('PA1')).toBeUndefined()
    expect(store.assignmentOf('PA0')).toMatchObject({ function: 'TIM2_CH1', label: 'ENC_A' })
    expect(store.peripherals.TIM2.params.opMode).toBe('pwm')
  })

  it('PWM → Encoder：PA1 被占用时整组确认，取消保持原状，确认后覆盖并保留 PA0', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0, label: 'ENC_A' })
    store.setPinAssignment('PA1', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { opMode: 'pwm', frequencyHz: 1000, dutyPercent: 25 },
      remap: 0,
    })
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce(new Error('cancel'))
    const { switchMode } = await mountActiveCard(pinia)

    await switchMode('Encoder')
    // 仅 PA1 需要覆盖确认；PA0 已按同一路由分配，不重复询问
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(store.config)).toBe(before)

    confirm.mockResolvedValueOnce(okConfirm)
    await switchMode('Encoder')
    expect(store.assignmentOf('PA1')).toMatchObject({ mode: 'AF', function: 'TIM2_CH2', remap: 0 })
    expect(store.assignmentOf('PA0')).toMatchObject({ function: 'TIM2_CH1', label: 'ENC_A' })
    expect(store.peripherals.TIM2.params.opMode).toBe('encoder')

    expect(store.undoPinOverwrite()).toBe('PA1')
    expect(store.assignmentOf('PA1')).toMatchObject({ mode: 'OUTPUT', label: 'LED' })
    expect(store.peripherals.TIM2.params.opMode).toBe('pwm')
  })

  it('Encoder → PWM：保留同路 PA0 仅确认释放 PA1，取消不改，撤回恢复双路', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0, label: 'ENC_A' })
    store.setPinAssignment('PA1', 'AF', { function: 'TIM2_CH2', remap: 0 })
    store.setPinAssignment('PB0', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { opMode: 'encoder', encoderPull: 'Up', encoderFilter: 3 },
      remap: 0,
    })
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce(new Error('cancel'))
    const { switchMode } = await mountActiveCard(pinia)

    await switchMode('PWM')
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(store.config)).toBe(before)

    confirm.mockResolvedValueOnce(okConfirm)
    await switchMode('PWM')
    expect(store.assignmentOf('PA0')).toMatchObject({
      mode: 'AF', function: 'TIM2_CH1', remap: 0, label: 'ENC_A',
    })
    expect(store.assignmentOf('PA1')).toBeUndefined()
    expect(store.assignmentOf('PB0')).toMatchObject({ mode: 'OUTPUT' })
    expect(store.peripherals.TIM2).toMatchObject({ enabled: true, remap: 0, params: { opMode: 'pwm' } })

    expect(store.undoPinOverwrite()).toBe('PA1')
    expect(store.assignmentOf('PA1')).toMatchObject({ function: 'TIM2_CH2', remap: 0 })
    expect(store.peripherals.TIM2.params.opMode).toBe('encoder')
  })

  it('PWM → Update：整组释放手工分配的残留 TIM2 通道', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA2', 'AF', { function: 'TIM2_CH3', remap: 0 })
    store.setPinAssignment('PB0', 'OUTPUT', { label: 'LED' })
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue(okConfirm)
    const { switchMode } = await mountActiveCard(pinia)
    await switchMode('Update interrupt')
    expect(store.peripherals.TIM2.params.opMode).toBe('update')
    expect(store.assignmentOf('PA2')).toBeUndefined()
    expect(store.assignmentOf('PB0')?.label).toBe('LED')
  })

  it('Encoder → Update：释放双路、取消保持原状、确认后不改独立 NVIC', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })
    store.setPinAssignment('PA1', 'AF', { function: 'TIM2_CH2', remap: 0 })
    store.setPinAssignment('PB0', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { opMode: 'encoder', encoderPull: 'None', encoderFilter: 0 },
      remap: 0,
    })
    store.setInterrupt('TIM2', { enabled: true, priority: 4 })
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
      .mockResolvedValueOnce(okConfirm)
      .mockRejectedValueOnce(new Error('cancel'))
    const { switchMode } = await mountActiveCard(pinia)

    await switchMode('Update interrupt')
    expect(confirm).toHaveBeenCalledTimes(2)
    expect(JSON.stringify(store.config)).toBe(before)

    confirm.mockReset()
    confirm.mockResolvedValue(okConfirm)
    await switchMode('Update interrupt')
    expect(store.assignmentOf('PA0')).toBeUndefined()
    expect(store.assignmentOf('PA1')).toBeUndefined()
    expect(store.assignmentOf('PB0')).toMatchObject({ mode: 'OUTPUT' })
    expect(store.peripherals.TIM2).toMatchObject({ enabled: true, params: { opMode: 'update' } })
    expect(store.interrupts).toEqual([{ irq: 'TIM2', enabled: true, priority: 4 }])

    expect(store.undoPinOverwrite()).toBe('PA0、PA1')
    expect(store.assignmentOf('PA0')).toMatchObject({ function: 'TIM2_CH1' })
    expect(store.assignmentOf('PA1')).toMatchObject({ function: 'TIM2_CH2' })
    expect(store.peripherals.TIM2.params.opMode).toBe('encoder')
  })

  it('Update → Encoder：无引脚模式激活双路，保留独立 NVIC 与无关 GPIO', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PB0', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', { enabled: true, params: { opMode: 'update', frequencyHz: 1000 } })
    store.setInterrupt('TIM2', { enabled: true, priority: 6 })
    const { switchMode } = await mountActiveCard(pinia)
    await switchMode('Encoder')

    expect(store.assignmentOf('PA0')).toMatchObject({ function: 'TIM2_CH1', remap: 0 })
    expect(store.assignmentOf('PA1')).toMatchObject({ function: 'TIM2_CH2', remap: 0 })
    expect(store.assignmentOf('PB0')).toMatchObject({ mode: 'OUTPUT' })
    expect(store.peripherals.TIM2.params.opMode).toBe('encoder')
    expect(store.interrupts).toEqual([{ irq: 'TIM2', enabled: true, priority: 6 }])
  })
})

describe('TIM2 编码器模式：参数与引脚面板', () => {
  it('Encoder 参数只显示 encoderPull/encoderFilter，面板显示 CH1/CH2 两路，不出现 Update NVIC', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })
    store.setPinAssignment('PA1', 'AF', { function: 'TIM2_CH2', remap: 0 })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { opMode: 'encoder', encoderPull: 'Up', encoderFilter: 5 },
      remap: 0,
    })
    const { html } = await mountActiveCard(pinia)
    expect(html).toContain('Encoder')
    expect(html).toContain('输入偏置')
    expect(html).toContain('输入滤波')
    expect(html).not.toContain('频率 (Hz)')
    expect(html).not.toContain('占空比 (%)')
    expect(html).not.toContain('NVIC 中断')
    expect(html).toContain('remap 0: CH1=PA0 CH2=PA1')
    expect(html).toContain('CH1')
    expect(html).toContain('CH2')
    expect(html).toContain('PA0')
    expect(html).toContain('PA1')
  })
})
