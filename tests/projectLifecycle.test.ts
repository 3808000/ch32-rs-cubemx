import { createPinia, setActivePinia } from 'pinia'
import { effectScope } from 'vue'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useProjectStore } from '@/controllers/project'
import { useHistory } from '@/components/common/useHistory'
import { useProjectAutosave } from '@/components/common/useProjectAutosave'
import { currentAutosave, stopAutosave } from '@/services/projectStorage'
import * as desktop from '@/services/desktop'

const files = new Map<string, string>()
const slot = 'ch32-rs-cubemx:project'
const chip = 'CH32V203C8T6'
let root: ReturnType<typeof effectScope>

beforeEach(() => {
  files.clear()
  setActivePinia(createPinia())
  root = effectScope()
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => files.get(key) ?? null,
    setItem: (key: string, text: string) => files.set(key, text),
  })
  vi.spyOn(desktop, 'isDesktopApp').mockReturnValue(true)
  vi.spyOn(desktop, 'projectsRootNative').mockResolvedValue('/projects')
  vi.spyOn(desktop, 'readTextFileNative').mockImplementation(async path => {
    if (!files.has(path)) throw 'NOT_FOUND'
    return files.get(path)!
  })
  vi.spyOn(desktop, 'writeTextFileNative').mockImplementation(async (path, text) => {
    files.set(path, text)
  })
  vi.spyOn(desktop, 'createTextFileNative').mockImplementation(async (path, text) => {
    if (files.has(path)) throw new Error('文件已存在')
    files.set(path, text)
  })
})

afterEach(() => {
  root.stop()
  stopAutosave()
  vi.restoreAllMocks()
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function create(name: string) {
  return useProjectStore().switchProject({ kind: 'new', name, chip, location: '/projects' })
}

describe('工程身份与写盘边界', () => {
  it('新建同芯片工程清除旧配置、撤回栈和导出快照', async () => {
    const store = useProjectStore()
    const history = root.run(() => useHistory())!
    await create('A')
    store.setPinAssignment('PA0', 'OUTPUT')
    store.setInterrupt('TIM2', { enabled: true })
    store.setExportSnapshot({ 'src/main.rs': 'old' })
    await create('B')
    expect(store.projectName).toBe('B')
    expect(store.assignments).toEqual([])
    expect(store.interrupts).toEqual([])
    expect(store.lastExportSnapshot).toBeNull()
    expect(history.undo()).toBe(false)
    expect(JSON.parse(files.get('/projects/a/cube.json')!).pins).toHaveLength(1)
  })

  it('同名创建失败不覆盖原文件或切换会话', async () => {
    const store = useProjectStore()
    await create('A')
    files.set('/projects/b/cube.json', '保留')
    const id = store.sessionId
    await expect(create('B')).rejects.toThrow()
    expect(store.sessionId).toBe(id)
    expect(store.projectName).toBe('A')
    expect(files.get('/projects/b/cube.json')).toBe('保留')
  })

  it('保存失败或外部改动不清脏，阻止切换', async () => {
    const store = useProjectStore()
    await create('A')
    store.setPrefix('edit')
    files.set('/projects/a/cube.json', '外部更新')
    expect(await store.save()).toBe(false)
    expect(store.dirty).toBe(true)
    await expect(create('B')).rejects.toThrow()
    expect(files.get('/projects/a/cube.json')).toBe('外部更新')
    expect(files.has('/projects/b/cube.json')).toBe(false)
  })

  it('慢写使用独立快照，后续编辑保持 dirty，迟到的保存不影响新工程与恢复目录', async () => {
    const store = useProjectStore()
    await create('A')
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    vi.mocked(desktop.writeTextFileNative).mockImplementationOnce(async (path, text) => {
      await gate
      files.set(path, text)
    })
    store.setPinAssignment('PA0', 'INPUT')
    const first = store.save()
    store.setPinAssignment('PA1', 'INPUT')
    release()
    expect(await first).toBe(false)
    expect(store.dirty).toBe(true)
    expect(JSON.parse(files.get('/projects/a/cube.json')!).pins).toHaveLength(1)
    const late = store.save()
    store.openConfig({ ...store.config, projectName: 'B' })
    store.setPrefix('new')
    await late
    expect(store.dirty).toBe(true)
    expect(await store.save()).toBe(true)
    setActivePinia(createPinia())
    const next = useProjectStore()
    expect(next.restore()).toBe(true)
    expect(next.projectName).toBe('B')
    expect(next.projectFile).toBeNull()
    expect(JSON.parse(files.get('/projects/a/cube.json')!).projectName).toBe('A')
  })

  it('损坏的索引不能被当成空库写回', async () => {
    files.set('/projects.json', '{')
    await expect(create('A')).rejects.toThrow()
    expect(files.get('/projects.json')).toBe('{')
    expect(files.has('/projects/a/cube.json')).toBe(false)
  })

  it('首页退出后，Pinout 和 Clock 的连续编辑仍分别保存', async () => {
    vi.useFakeTimers()
    vi.mocked(desktop.isDesktopApp).mockReturnValue(false)
    const store = useProjectStore()
    root.run(useProjectAutosave)
    const home = root.run(() => effectScope())!
    await create('A')
    home.stop()
    store.setPinAssignment('PA0', 'OUTPUT')
    await vi.advanceTimersByTimeAsync(2100)
    expect(JSON.parse(files.get(slot)!).pins).toHaveLength(1)
    store.setView('clock')
    store.toggleClockLock('sysclk')
    await vi.advanceTimersByTimeAsync(2100)
    expect(JSON.parse(files.get(slot)!).clock.locked).toContain('sysclk')
    expect(store.dirty).toBe(false)
    root.stop()
    expect(currentAutosave()).toBeNull()
  })

  it('写盘被拒时保持脏状态，取消关闭后仍可再次保存', async () => {
    const store = useProjectStore()
    await create('A')
    vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), confirm: () => false })
    const listener = vi.spyOn(desktop, 'guardWindowClose').mockResolvedValue(vi.fn())
    root.run(useProjectAutosave)
    const canClose = listener.mock.calls[0][0]
    store.setPrefix('pending')
    vi.mocked(desktop.writeTextFileNative).mockRejectedValueOnce(new Error('只读'))
    expect(await canClose()).toBe(false)
    expect(store.dirty).toBe(true)
    expect(store.lastSavedAt).toBeNull()
    expect(await canClose()).toBe(true)
    expect(store.dirty).toBe(false)
    expect(JSON.parse(files.get('/projects/a/cube.json')!).naming.prefix).toBe('pending')
  })

  it('磁盘打开和冷启动恢复绑定同一份文件，独立导入解绑', async () => {
    const store = useProjectStore()
    await create('A')
    await create('B')
    await store.switchProject({ kind: 'disk', dir: '/projects/a' })
    setActivePinia(createPinia())
    const restored = useProjectStore()
    expect(restored.restore()).toBe(true)
    expect(restored.projectFile?.dir).toBe('/projects/a')
    restored.setPrefix('disk')
    await restored.switchProject({ kind: 'config', config: { ...restored.config, projectName: '独立' } })
    restored.setPrefix('detached')
    await restored.save()
    expect(JSON.parse(files.get('/projects/a/cube.json')!).naming.prefix).toBe('disk')
    expect(JSON.parse(files.get('/projects/b/cube.json')!).naming.prefix).toBe('')
    expect(restored.projectFile).toBeNull()
  })
  it('在首页刚修改就从最近列表重开同一工程，不会载入保存前的版本', async () => {
    vi.mocked(desktop.isDesktopApp).mockReturnValue(false)
    const store = useProjectStore()
    await create('A')
    store.setPrefix('fresh')
    await store.switchProject({ kind: 'recent', id: chip + ':A' })
    expect(store.prefix).toBe('fresh')
  })

  it('两个并发写入按发起顺序提交，最终索引和文件均为最新编辑', async () => {
    const store = useProjectStore()
    await create('A')
    store.setProjectName('one')
    const first = store.save()
    store.setProjectName('two')
    const second = store.save()
    expect(await Promise.all([first, second])).toEqual([false, true])
    expect(JSON.parse(files.get('/projects.json')!).entries.map((e: {name: string}) => e.name)).toEqual(['two'])
    expect(JSON.parse(files.get('/projects/a/cube.json')!).projectName).toBe('two')
    expect(store.dirty).toBe(false)
  })

  it('桌面最近项按目录打开，重名保存失败保留原工程名', async () => {
    const store = useProjectStore()
    await create('A')
    await create('B')
    await store.switchProject({ kind: 'recent', id: chip + ':A' })
    expect(store.projectFile?.dir).toBe('/projects/a')
    expect(await store.save('B')).toBe(false)
    expect(store.projectName).toBe('A')
    expect(store.dirty).toBe(false)
    expect(await store.save('C')).toBe(true)
    expect(store.projectName).toBe('C')
    expect(JSON.parse(files.get('/projects/a/cube.json')!).projectName).toBe('C')
  })

})
