// M21.3 首批：定时器 Update interrupt 模式 UI 交互回归（数据驱动，无芯片/实例硬编码）。
// 覆盖 rolesForMode 显式空引脚、无引脚激活/隐藏 remap、整组覆盖确认、NVIC 独立配置与停用保留。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ElMessageBox } from 'element-plus'
import { setActivePinia, createPinia } from 'pinia'
import { createSSRApp } from 'vue'
import { setupStore, stubElement } from './timerUiFixture'
import { renderToString } from '@vue/server-renderer'
import { PERI_KIND_META } from '@/model/peripherals/descriptor'
import { rolesForMode, MODE_PARAM_KEY } from '@/model/peripherals/modes'
import { PERIPHERAL_COLLAPSE_KEY } from '@/components/PeripheralConfigCard.vue'

const { default: PeripheralConfigCard } = await import('@/components/PeripheralConfigCard.vue')
const { default: PeripheralWorkspaceView } = await import('@/views/PeripheralWorkspaceView.vue')

afterEach(() => { vi.restoreAllMocks() })

beforeEach(() => {
  setActivePinia(createPinia())
})

describe('rolesForMode：显式 pins:[] 表示无引脚，缺省仍回退', () => {
  it('显式空数组返回 []，不回落类别核心角色', () => {
    expect(rolesForMode({ id: 'update', label: 'Update interrupt', pins: [] }, PERI_KIND_META.usart.coreRoles)).toEqual([])
    expect(rolesForMode({ id: 'update', label: 'Update interrupt', pins: [] }, ['ch1'])).toEqual([])
  })

  it('缺省 pins 或非法角色仍回退到 fallback（不破坏既有模式）', () => {
    expect(rolesForMode({ id: 'pwm', label: 'PWM' }, ['ch1'])).toEqual(['ch1'])
    expect(rolesForMode({ id: 'x', label: 'X', pins: ['bogus'] }, ['ch1'])).toEqual(['ch1'])
    expect(rolesForMode(null, ['ch1'])).toEqual(['ch1'])
  })
})

describe('PeripheralConfigCard：Update 模式隐藏 remap/通道并接线 NVIC', () => {
  it('从已激活的 PWM 切换到更新中断时可取消、确认和撤回 PA0 的释放', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })
    store.setPeripheral('TIM2', { enabled: true, params: { frequencyHz: 500, dutyPercent: 70 }, remap: 0 })
    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
    app.use(pinia)
    const switchMode = stubElement(app)
    await renderToString(app)
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce('cancel')
    await switchMode('Update interrupt')
    expect(confirm).toHaveBeenCalledOnce()
    expect(JSON.stringify(store.config)).toBe(before)
    confirm.mockResolvedValueOnce('confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>)
    await switchMode('Update interrupt')
    expect(store.assignmentOf('PA0')).toBeFalsy()
    expect(store.peripherals.TIM2).toMatchObject({
      enabled: true, params: { opMode: 'update', frequencyHz: 500, dutyPercent: 70 },
    })
    expect(store.interrupts).toEqual([])
    expect(store.undoPinOverwrite()).toBe('PA0')
    expect(JSON.stringify(store.config)).toBe(before)
  })

  it('更新中断切回 PWM 时拒绝覆盖已有 GPIO，保留中断配置', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'OUTPUT', { label: 'LED' })
    store.setPeripheral('TIM2', { enabled: true, params: { opMode: 'update' } })
    store.setInterrupt('TIM2', { enabled: true, priority: 4 })
    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
    app.use(pinia)
    const switchMode = stubElement(app)
    await renderToString(app)
    const before = JSON.stringify(store.config)
    const confirm = vi.spyOn(ElMessageBox, 'confirm').mockRejectedValueOnce('cancel')
    await switchMode('PWM')
    expect(confirm).toHaveBeenCalledOnce()
    expect(JSON.stringify(store.config)).toBe(before)
  })

  it('激活 Update（无引脚）不显示 Remap/CH1 缺失，显示 NVIC 启用/优先级与中文提示', async () => {
    const { pinia, store } = setupStore()
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { [MODE_PARAM_KEY]: 'update', frequencyHz: 1000 },
      remap: 0,
    })

    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
    app.use(pinia)
    app.provide(PERIPHERAL_COLLAPSE_KEY, {})
    stubElement(app)
    const html = await renderToString(app)

    expect(html).toContain('Update interrupt')
    expect(html).not.toContain('Remap 档位')
    expect(html).not.toContain('CH1')
    expect(html).not.toContain('未分配')
    expect(html).toContain('NVIC')
    expect(html).toContain('TIM2')
    expect(html).toContain('优先级')
    expect(html).toContain('显式启用')
    // 仅查看/渲染不自动写中断配置
    expect(store.interrupts).toEqual([])
  })

  it('已显式启用 TIM2 中断时展示优先级；停用外设不破坏独立 IRQ 配置', async () => {
    const { pinia, store } = setupStore()
    store.setInterrupt('TIM2', { enabled: true, priority: 5 })
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { [MODE_PARAM_KEY]: 'update', frequencyHz: 1000 },
      remap: 0,
    })

    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
    app.use(pinia)
    app.provide(PERIPHERAL_COLLAPSE_KEY, {})
    stubElement(app)
    const html = await renderToString(app)
    expect(html).toContain('TIM2')
    expect(html).toMatch(/P5/)

    // 独立 IRQ 配置不随外设停用而移除或改写（UI 停用只走外设状态/引脚）
    store.setPeripheralEnabled('TIM2', false)
    expect(store.interrupts).toEqual([{ irq: 'TIM2', enabled: true, priority: 5 }])
  })

  it('PWM 模式保持既有 Remap/CH1 界面，不出现 Update 的 NVIC 区块', async () => {
    const { pinia, store } = setupStore()
    store.setPinAssignment('PA0', 'AF', { function: 'TIM2_CH1', remap: 0 })

    const app = createSSRApp(PeripheralConfigCard, { id: 'TIM2', workspace: true })
    app.use(pinia)
    app.provide(PERIPHERAL_COLLAPSE_KEY, {})
    stubElement(app)
    const html = await renderToString(app)
    expect(html).toContain('Remap 档位')
    expect(html).toContain('CH1')
    expect(html).not.toContain('NVIC 中断')
  })
})

describe('PeripheralWorkspaceView：未激活选 Update / 激活后模式回显', () => {
  it('未激活可选 Update interrupt 模式并保留 Activate', async () => {
    const { pinia, store } = setupStore()
    store.setPeripheral('TIM2', {
      enabled: false,
      params: { [MODE_PARAM_KEY]: 'update', frequencyHz: 1000 },
      remap: 0,
    })

    const app = createSSRApp(PeripheralWorkspaceView, { id: 'TIM2' })
    app.use(pinia)
    app.provide(PERIPHERAL_COLLAPSE_KEY, {})
    stubElement(app)
    const html = await renderToString(app)
    expect(html).toContain('Select mode')
    expect(html).toContain('Update interrupt')
    expect(html).toContain('Activate')
  })

  it('激活 Update 后页头回显 Update interrupt 且配置体无 Remap/CH1', async () => {
    const { pinia, store } = setupStore()
    store.setPeripheral('TIM2', {
      enabled: true,
      params: { [MODE_PARAM_KEY]: 'update', frequencyHz: 1000 },
      remap: 0,
    })

    const app = createSSRApp(PeripheralWorkspaceView, { id: 'TIM2' })
    app.use(pinia)
    app.provide(PERIPHERAL_COLLAPSE_KEY, {})
    stubElement(app)
    const html = await renderToString(app)
    expect(html).toContain('Mode: Update interrupt')
    expect(html).not.toContain('Remap 档位')
    expect(html).not.toContain('CH1')
  })
})
