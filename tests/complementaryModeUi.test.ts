// M21.3 TIM1 互补 PWM UI 回归：动态 pairs 子集引脚、整组确认/取消/撤回、同脚换档标签与显示。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ElMessageBox } from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { PERIPHERAL_COLLAPSE_KEY } from '@/components/PeripheralConfigCard.vue'
import { setupStore, stubElement } from './timerUiFixture'

const { default: PeripheralConfigCard } = await import('@/components/PeripheralConfigCard.vue')

const TIM1_PARAMS = {
  opMode: 'complementary',
  frequencyHz: 20000,
  pairs: 'CH1',
  deadTimeNs: 500,
  dutyPercent: 50,
  duty2Percent: 50,
  duty3Percent: 50,
}

async function renderCard(pinia: ReturnType<typeof createPinia>) {
  const app = createSSRApp(PeripheralConfigCard, { id: 'TIM1', workspace: true })
  app.use(pinia)
  app.provide(PERIPHERAL_COLLAPSE_KEY, {})
  const controls = stubElement(app)
  const html = await renderToString(app)
  return { html, controls }
}

/** 下拉/事件处理器经 emit 派发，等待异步整组确认链完成。 */
const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0))

function setupComplementary(store: ReturnType<typeof setupStore>['store']) {
  store.setPinAssignment('PA8', 'AF', { function: 'TIM1_CH1', remap: 0, label: 'MAIN_A' })
  store.setPinAssignment('PB13', 'AF', { function: 'TIM1_CH1N', remap: 0, label: 'COMP_A' })
  store.setPeripheral('TIM1', {
    enabled: true,
    params: { ...TIM1_PARAMS },
    remap: 0,
  })
}

const okConfirm = 'confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>

beforeEach(() => {
  setActivePinia(createPinia())
})

afterEach(() => {
  vi.restoreAllMocks()
})

describe('TIM1 互补 PWM：动态模式与显示', () => {
  it('PWM → Complementary PWM 使用动态 CH1 子集（只加 PA8/PB13，不申请全部六脚）', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA8', 'AF', { function: 'TIM1_CH1', remap: 0, label: 'MAIN_A' })
    store.setPeripheral('TIM1', {
      enabled: true,
      params: { opMode: 'pwm', frequencyHz: 20000, dutyPercent: 50 },
      remap: 0,
    })
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
    const { controls } = await renderCard(pinia)
    await controls('Complementary PWM')

    expect(confirm).not.toHaveBeenCalled()
    expect(store.assignmentOf('PA8')).toMatchObject({
      mode: 'AF', function: 'TIM1_CH1', remap: 0, label: 'MAIN_A',
    })
    expect(store.assignmentOf('PB13')).toMatchObject({
      mode: 'AF', function: 'TIM1_CH1N', remap: 0,
    })
    expect(store.assignmentOf('PA9')).toBeUndefined()
    expect(store.assignmentOf('PA10')).toBeUndefined()
    expect(store.assignmentOf('PA7')).toBeUndefined()
    expect(store.peripherals.TIM1).toMatchObject({
      enabled: true,
      remap: 0,
      params: { opMode: 'complementary', pairs: 'CH1', deadTimeNs: 500 },
    })

    expect(store.undoPinOverwrite()).toBe('PB13')
    expect(store.assignmentOf('PB13')).toBeUndefined()
    expect(store.assignmentOf('PA8')).toMatchObject({ function: 'TIM1_CH1', label: 'MAIN_A' })
    expect(store.peripherals.TIM1.params.opMode).toBe('pwm')
  })

  it('互补模式只显示当前 pairs 的占空比参数与 Remap 通道摘要', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    const { html } = await renderCard(pinia)
    expect(html).toContain('Complementary PWM')
    expect(html).toContain('互补通道对')
    expect(html).toContain('死区 (ns)')
    expect(html).toContain('占空比 CH1 (%)')
    expect(html).not.toContain('占空比 CH2 (%)')
    expect(html).not.toContain('占空比 CH3 (%)')
    expect(html).toContain('remap 0: CH1=PA8 CH1N=PB13')
  })
})

describe('TIM1 互补 PWM：pairs 整组增删确认与撤回', () => {
  it('CH1 → CH1+CH2 添加双路：占用脚取消保持原状，确认后整组写入并可撤回', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    store.setPinAssignment('PA9', 'OUTPUT', { label: 'USER_PIN' })
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce(new Error('cancel'))
    const { controls } = await renderCard(pinia)

    controls.select('peri-param-TIM1-pairs', 'CH1+CH2')
    await flush()
    expect(confirm).toHaveBeenCalledTimes(1)
    expect(JSON.stringify(store.config)).toBe(before)

    confirm.mockResolvedValueOnce(okConfirm)
    controls.select('peri-param-TIM1-pairs', 'CH1+CH2')
    await flush()
    expect(store.assignmentOf('PA8')).toMatchObject({ function: 'TIM1_CH1', label: 'MAIN_A' })
    expect(store.assignmentOf('PB13')).toMatchObject({ function: 'TIM1_CH1N', label: 'COMP_A' })
    expect(store.assignmentOf('PA9')).toMatchObject({ mode: 'AF', function: 'TIM1_CH2', remap: 0 })
    expect(store.assignmentOf('PB14')).toMatchObject({ mode: 'AF', function: 'TIM1_CH2N', remap: 0 })
    expect(store.peripherals.TIM1.params.pairs).toBe('CH1+CH2')

    expect(store.undoPinOverwrite()).toBe('PA9、PB14')
    expect(store.assignmentOf('PA9')).toMatchObject({ mode: 'OUTPUT', label: 'USER_PIN' })
    expect(store.assignmentOf('PB14')).toBeUndefined()
    expect(store.peripherals.TIM1.params.pairs).toBe('CH1')
  })

  it('CH1+CH2 → CH1 移除双路：取消整组确认保持原状，确认后保留同路标签并可撤回', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    store.setPinAssignment('PA9', 'AF', { function: 'TIM1_CH2', remap: 0, label: 'MAIN_B' })
    store.setPinAssignment('PB14', 'AF', { function: 'TIM1_CH2N', remap: 0, label: 'COMP_B' })
    store.setPeripheral('TIM1', { enabled: true, params: { ...TIM1_PARAMS, pairs: 'CH1+CH2' }, remap: 0 })
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm')
      .mockRejectedValueOnce(new Error('cancel'))
    const { controls } = await renderCard(pinia)

    controls.select('peri-param-TIM1-pairs', 'CH1')
    await flush()
    expect(confirm).toHaveBeenCalledOnce()
    const message = confirm.mock.calls[0][0]
    const preview = await renderToString(message as import('vue').VNode)
    expect(preview).toContain('PA9')
    expect(preview).toContain('PB14')
    expect(JSON.stringify(store.config)).toBe(before)

    confirm.mockReset()
    confirm.mockResolvedValue(okConfirm)
    controls.select('peri-param-TIM1-pairs', 'CH1')
    await flush()
    expect(store.assignmentOf('PA8')).toMatchObject({ function: 'TIM1_CH1', label: 'MAIN_A' })
    expect(store.assignmentOf('PB13')).toMatchObject({ function: 'TIM1_CH1N', label: 'COMP_A' })
    expect(store.assignmentOf('PA9')).toBeUndefined()
    expect(store.assignmentOf('PB14')).toBeUndefined()
    expect(store.peripherals.TIM1.params.pairs).toBe('CH1')

    expect(store.undoPinOverwrite()).toBe('PA9、PB14')
    expect(store.assignmentOf('PA9')).toMatchObject({ function: 'TIM1_CH2', label: 'MAIN_B' })
    expect(store.assignmentOf('PB14')).toMatchObject({ function: 'TIM1_CH2N', label: 'COMP_B' })
    expect(store.peripherals.TIM1.params.pairs).toBe('CH1+CH2')
  })

  it('pairs 变化后显示跟随动态模式（增加 CH2 参数与 Remap 摘要）', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    store.setPinAssignment('PA9', 'AF', { function: 'TIM1_CH2', remap: 0 })
    store.setPinAssignment('PB14', 'AF', { function: 'TIM1_CH2N', remap: 0 })
    store.setPeripheral('TIM1', { enabled: true, params: { ...TIM1_PARAMS, pairs: 'CH1+CH2' }, remap: 0 })
    const { html } = await renderCard(pinia)
    expect(html).toContain('占空比 CH1 (%)')
    expect(html).toContain('占空比 CH2 (%)')
    expect(html).not.toContain('占空比 CH3 (%)')
    expect(html).toContain('remap 0: CH1=PA8 CH1N=PB13 CH2=PA9 CH2N=PB14')
  })
})

describe('TIM1 互补 PWM：同脚换档保留标签与整组切换', () => {
  it('remap 0 → 1：共享 PA8/PA9 换档保留标签，旧互补脚释放、新互补脚加入，可撤回', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    store.setPinAssignment('PA9', 'AF', { function: 'TIM1_CH2', remap: 0, label: 'MAIN_B' })
    store.setPinAssignment('PB14', 'AF', { function: 'TIM1_CH2N', remap: 0, label: 'COMP_B' })
    store.setPeripheral('TIM1', { enabled: true, params: { ...TIM1_PARAMS, pairs: 'CH1+CH2' }, remap: 0 })
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue(okConfirm)
    const { controls } = await renderCard(pinia)

    controls.select('.pc-remap-select', 1)
    await flush()
    expect(confirm).toHaveBeenCalledOnce()
    expect(store.assignmentOf('PA8')).toMatchObject({
      function: 'TIM1_CH1', remap: 1, label: 'MAIN_A',
    })
    expect(store.assignmentOf('PA9')).toMatchObject({
      function: 'TIM1_CH2', remap: 1, label: 'MAIN_B',
    })
    expect(store.assignmentOf('PA7')).toMatchObject({ function: 'TIM1_CH1N', remap: 1 })
    expect(store.assignmentOf('PB0')).toMatchObject({ function: 'TIM1_CH2N', remap: 1 })
    expect(store.assignmentOf('PB13')).toBeUndefined()
    expect(store.assignmentOf('PB14')).toBeUndefined()
    expect(store.assignmentOf('PA10')).toBeUndefined()
    expect(store.peripherals.TIM1).toMatchObject({ remap: 1, params: { pairs: 'CH1+CH2' } })

    const undone = store.undoPinOverwrite()
    expect(undone).toContain('PA8')
    expect(store.assignmentOf('PA8')).toMatchObject({ remap: 0, label: 'MAIN_A' })
    expect(store.assignmentOf('PA9')).toMatchObject({ remap: 0, label: 'MAIN_B' })
    expect(store.assignmentOf('PB13')).toMatchObject({ function: 'TIM1_CH1N', remap: 0, label: 'COMP_A' })
    expect(store.assignmentOf('PB14')).toMatchObject({ function: 'TIM1_CH2N', remap: 0, label: 'COMP_B' })
    expect(store.assignmentOf('PA7')).toBeUndefined()
    expect(store.assignmentOf('PB0')).toBeUndefined()
    expect(store.peripherals.TIM1.remap).toBe(0)
  })

  it('互补模式切回 PWM 仅保留 CH1/PA8 并释放其余通道；切 Update 释放当前子集', async () => {
    const { pinia, store } = setupStore()
    setupComplementary(store)
    store.setPinAssignment('PA9', 'AF', { function: 'TIM1_CH2', remap: 0 })
    store.setPinAssignment('PB14', 'AF', { function: 'TIM1_CH2N', remap: 0 })
    store.setInterrupt('TIM1_UP', { enabled: true, priority: 3 })
    store.setPeripheral('TIM1', { enabled: true, params: { ...TIM1_PARAMS, pairs: 'CH1+CH2' }, remap: 0 })
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue(okConfirm)
    const { controls } = await renderCard(pinia)

    await controls('PWM')
    expect(store.assignmentOf('PA8')).toMatchObject({ function: 'TIM1_CH1', label: 'MAIN_A' })
    expect(store.assignmentOf('PB13')).toBeUndefined()
    expect(store.assignmentOf('PA9')).toBeUndefined()
    expect(store.assignmentOf('PB14')).toBeUndefined()
    expect(store.peripherals.TIM1.params.opMode).toBe('pwm')
    expect(store.interrupts).toEqual([{ irq: 'TIM1_UP', enabled: true, priority: 3 }])

    confirm.mockClear()
    await controls('Update interrupt')
    expect(store.assignmentOf('PA8')).toBeUndefined()
    expect(store.peripherals.TIM1.params.opMode).toBe('update')
    expect(store.interrupts).toEqual([{ irq: 'TIM1_UP', enabled: true, priority: 3 }])
  })
})
