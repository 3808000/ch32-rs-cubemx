import { ElMessageBox } from 'element-plus'
import { createPinia, setActivePinia } from 'pinia'
import { effectScope, type EffectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useHistory } from '@/components/common/useHistory'
import { usePinOverwrite } from '@/components/pinout/usePinOverwrite'
import { useProjectStore } from '@/controllers/project'

let scope: EffectScope
beforeEach(() => {
  scope = effectScope()
  setActivePinia(createPinia())
})
afterEach(() => {
  scope.stop()
  vi.restoreAllMocks()
})

const ok = 'confirm' as Awaited<ReturnType<typeof ElMessageBox.confirm>>

function setup() {
  const store = useProjectStore()
  store.loadConfig({ chip: 'CH32V203C8T6' })
  store.setPinAssignment('PA9', 'AF', { function: 'USART1_TX', remap: 0 })
  store.setPinAssignment('PA10', 'AF', { function: 'USART1_RX', remap: 0 })
  store.setPinAssignment('PB6', 'OUTPUT', { label: 'LED' })
  store.setPinAssignment('PB7', 'INPUT')
  store.addGroup({ name: 'serial', pins: ['PA10', 'PA9'] })
  store.setPeripheral('USART1', { enabled: true, params: {}, remap: 0 })
  store.dirty = false
  const history = scope.run(() => useHistory())!
  const before = JSON.stringify(store.config)
  const { requestPeripheral } = usePinOverwrite(store)
  const switchPins = () => requestPeripheral('USART1', { enabled: true, params: {}, remap: 1 }, [
    { pin: 'PB6', signal: 'USART1_TX' }, { pin: 'PB7', signal: 'USART1_RX' },
  ], ['PA9', 'PA10'])
  return { store, history, before, switchPins }
}

describe('整组引脚变更', () => {
  it.each([2, 3, 4])('第 %i 次确认时取消，不写入引脚、分组、外设或历史', async cancelAt => {
    const { store, history, before, switchPins } = setup()
    let count = 0
    vi.spyOn(ElMessageBox, 'confirm').mockImplementation(async () => {
      expect(JSON.stringify(store.config)).toBe(before)
      if (++count === cancelAt) throw new Error('cancel')
      return ok
    })
    expect(await switchPins()).toBe(false)
    expect(count).toBe(cancelAt)
    expect(JSON.stringify(store.config)).toBe(before)
    expect(store.dirty).toBe(false)
    expect(store.pinOverwriteHistory).toEqual([])
    expect(history.canUndo.value).toBe(false)
  })

  it('成功后整组撤销，恢复引脚次序与原分组并保留无关参数编辑', async () => {
    const { store, before, switchPins } = setup()
    vi.spyOn(ElMessageBox, 'confirm').mockResolvedValue(ok)
    expect(await switchPins()).toBe(true)
    expect(store.pinOverwriteHistory).toHaveLength(1)
    expect(store.assignmentOf('PA9')).toBeUndefined()
    expect(store.assignmentOf('PB6')).toMatchObject({ function: 'USART1_TX', remap: 1 })
    store.setPeripheral('SPI1', { enabled: false, params: { frequency: 2000 } })
    store.undoPinOverwrite()
    expect(store.config).toEqual({
      ...JSON.parse(before),
      peripherals: { ...JSON.parse(before).peripherals, SPI1: store.peripherals.SPI1 },
    })
    expect(store.peripherals.SPI1.params.frequency).toBe(2000)
  })

  it('确认期间工程有新编辑，整组确认作废', async () => {
    const { store, switchPins } = setup()
    vi.spyOn(ElMessageBox, 'confirm').mockImplementation(async () => {
      store.setPinLabel('PB7', 'new')
      return ok
    })
    expect(await switchPins()).toBe(false)
    expect(store.assignmentOf('PB7')?.label).toBe('new')
    expect(store.assignmentOf('PB6')?.mode).toBe('OUTPUT')
    expect(store.pinOverwriteHistory).toEqual([])
  })
})
