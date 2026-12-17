// 引脚覆盖确认与撤回提示。整组变更全部确认后才允许写入当前工程。
import { h } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import type { useProjectStore } from '@/controllers/project'
import type { PeripheralState } from '@/model/types'

interface PinChange {
  pin: string
  action: string
}

export function usePinOverwrite(store: ReturnType<typeof useProjectStore>) {
  async function confirmChanges(changes: PinChange[], apply: () => void, grouped = false): Promise<boolean> {
    const { revision, sessionId, pinOverwriteHistory } = store
    const snapshot = () => JSON.stringify(changes.map(c => store.assignmentOf(c.pin)))
    const before = snapshot()
    const occupied = changes.flatMap(({ pin, action }) => {
      const existing = store.assignmentOf(pin)
      if (!existing) return []
      const label = existing.label ? `（${existing.label}）` : ''
      return [`${pin} · ${existing.function || existing.mode}${label} → ${action}`]
    })
    const prompts = grouped && occupied.length > 1
      ? [h('div', occupied.map(line => h('p', line)))]
      : occupied
    for (const message of prompts) {
      try {
        await ElMessageBox.confirm(message, '覆盖引脚配置', {
          confirmButtonText: '确认', cancelButtonText: '取消', type: 'warning',
        })
      } catch {
        return false
      }
      if (revision !== store.revision || sessionId !== store.sessionId ||
          pinOverwriteHistory !== store.pinOverwriteHistory || before !== snapshot()) return false
    }
    apply()
    return true
  }

  function requestOverwrite(pin: string, apply: () => void, action = '覆盖'): Promise<boolean> {
    return confirmChanges([{ pin, action }], () => store.applyPinOverwrite(pin, apply))
  }

  function requestPeripheral(
    id: string,
    state: PeripheralState,
    targets: { pin: string; signal: string }[],
    release: string[],
    confirmation: 'each' | 'group' | 'confirmed' = 'each',
  ): Promise<boolean> {
    const changes = [
      ...targets.map(({ pin, signal }) => ({ pin, action: `重分配为 ${signal}（remap ${state.remap}）` })),
      ...release.map(pin => ({ pin, action: `释放 ${id} 引脚` })),
    ]
    return confirmChanges(confirmation === 'confirmed' ? [] : changes, () => {
      if (!changes.length) {
        store.setPeripheral(id, state)
        return
      }
      store.applyPinOverwrite(changes.map(c => c.pin), () => {
        for (const { pin, signal } of targets) store.setPinAssignment(pin, 'AF', { function: signal, remap: state.remap })
        for (const pin of release) store.clearPin(pin)
        store.setPeripheral(id, state)
      }, id)
    }, confirmation === 'group')
  }

  function undo(): boolean {
    const pin = store.undoPinOverwrite()
    if (pin === null) {
      ElMessage.info('没有可撤回的操作')
      return false
    }
    ElMessage.success(`已撤回 ${pin} 的配置变更`)
    return true
  }

  return { requestOverwrite, requestPeripheral, undo }
}
