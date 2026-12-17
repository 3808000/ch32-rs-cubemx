// 只由应用根组件持有，工作区视图的挂载和卸载不影响订阅。
import { onScopeDispose } from 'vue'
import { useProjectStore } from '@/controllers/project'
import { guardWindowClose, isDesktopApp } from '@/services/desktop'
import { startAutosave } from '@/services/projectStorage'

export function useProjectAutosave(): void {
  const store = useProjectStore()
  const handle = startAutosave(
    () => store.config,
    () => store.projectOpened && store.dirty,
    { save: () => store.save() },
  )
  onScopeDispose(handle.stop)
  if (!isDesktopApp()) return

  const listener = guardWindowClose(async () => {
    if (store.switching) return false
    if (!store.dirty || await store.save()) return true
    // 落盘失败时保留编辑现场，允许用户在明确确认后放弃修改。
    return window.confirm('工程尚未保存。仍要关闭窗口并放弃未保存的修改吗？')
  }).catch(error => store.notify(`无法监听窗口关闭：${String(error)}`, 'warning'))
  onScopeDispose(() => { void listener.then(stop => stop?.()) })
}
