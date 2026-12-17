// 工程目录属于某一次打开的会话。异步任务只能更新自己捕获的文件基线。
import { watch } from 'vue'
import type { ProjectConfig } from '@/model/types'
import { createTextFileNative, isDesktopApp, readTextFileNative, writeTextFileNative } from './desktop'
import { parseProjectFile } from './projectFile'
import { joinFsPath, projectDirName, saveProjectEntryDisk } from './recentProjects'

const STORAGE_KEY = 'ch32-rs-cubemx:project'
export const AUTOSAVE_DEBOUNCE_MS = 2000
let lastSavedText: string | null = null

export interface ProjectFile {
  dir: string
  /** 原始文本保留缩进和未知字段，用于发现其他程序的写入。 */
  baseline: string
}

export interface ProjectSource {
  config: ProjectConfig
  file: ProjectFile | null
}

function parseConfig(text: string): ProjectConfig {
  const result = parseProjectFile(text)
  if ('error' in result) throw new Error(result.error)
  return result.config
}

export async function readDiskProject(dir: string): Promise<ProjectSource> {
  const baseline = await readTextFileNative(joinFsPath(dir, 'cube.json'))
  return { config: parseConfig(baseline), file: { dir, baseline } }
}

export async function createDiskProject(config: ProjectConfig, location: string): Promise<ProjectFile> {
  if (!location.trim()) throw new Error('请选择工程存储位置')
  const dir = joinFsPath(location, projectDirName(config.projectName))
  const baseline = JSON.stringify(config)
  await saveProjectEntryDisk(config, dir, () => createTextFileNative(joinFsPath(dir, 'cube.json'), baseline))
  return { dir, baseline }
}

/** 调用方传入独立快照。排队期间前一次写入可能成功，故在队列内部比较基线。 */
export async function saveProjectToDisk(config: ProjectConfig, file: ProjectFile): Promise<void> {
  const path = joinFsPath(file.dir, 'cube.json')
  const text = JSON.stringify(config)
  await saveProjectEntryDisk(config, file.dir, async () => {
    const current = await readTextFileNative(path)
    if (current !== file.baseline && current !== text) {
      throw new Error('磁盘上的 cube.json 已改变，请另存当前配置或重新打开工程')
    }
    if (current !== text) await writeTextFileNative(path, text)
    file.baseline = text
  })
}

/** 浏览器沿用单槽格式。桌面恢复信息与配置一次写入，不拼接旧版独立目录键。 */
export function saveProject(config: ProjectConfig, file: ProjectFile | null = null): void {
  const text = JSON.stringify(config)
  localStorage.setItem(STORAGE_KEY, file ? JSON.stringify({ file }) : text)
  lastSavedText = text
}

export function restoreProject(onError?: (message: string) => void): ProjectSource | null {
  lastSavedText = null
  try {
    const raw = localStorage.getItem(STORAGE_KEY)
    if (!raw) return null
    const stored = JSON.parse(raw)
    const file = isDesktopApp() && !stored?.version ? stored?.file : null
    if (file && (typeof file.dir !== 'string' || !file.dir.trim() || typeof file.baseline !== 'string')) return null
    const config = parseConfig(file ? file.baseline : raw)
    lastSavedText = JSON.stringify(config)
    return { file: file || null, config }
  } catch (error) {
    onError?.(error instanceof SyntaxError ? '本地快照不是合法的 JSON' : String(error))
    return null
  }
}

export function loadProject(): ProjectConfig | null {
  return restoreProject()?.config ?? null
}

/** 自动保存回调与节奏配置。 */
export interface AutosaveOptions {
  /** 应用使用控制器的保存流程，共用手动保存的版本检查和错误提示。 */
  save?: () => Promise<boolean>
  /** 防抖间隔（毫秒），默认 AUTOSAVE_DEBOUNCE_MS（2000）。 */
  debounceMs?: number
  /** 每次自动保存成功后回调；可用于同步 store.dirty/lastSavedAt（由接线方决定）。 */
  onSaved?: (savedAt: number) => void
  /** 保存失败回调（存储满/隐私模式等）。 */
  onError?: (error: unknown) => void
}

/** 自动保存订阅句柄。 */
export interface AutosaveHandle {
  /** 是否仍在运行。 */
  readonly active: boolean
  /** 最近一次自动保存成功的时间戳（毫秒）；从未保存为 null。 */
  readonly lastSavedAt: number | null
  /** 停止订阅并取消待执行的保存。 */
  stop(): void
  /** 立即尝试保存（仅当 dirty 且内容与上次写入不同）。 */
  flush(): void
}

let activeAutosave: AutosaveHandle | null = null

/**
 * 启动自动保存（幂等：重复调用返回同一句柄）。
 *
 * - 订阅 `isDirty`：false→true 时开始 2s 防抖计时，true→false（手动保存/openConfig）取消计时；
 * - 深度订阅 `getConfig`：dirty 保持 true 时的连续编辑会重新计时，保证防抖语义；
 * - 写盘前比较序列化内容，与手动 saveProject()/上次自动保存一致时跳过，避免覆盖与重复写；
 * - `onSaved` 由接线方用于把 store.dirty 置回 false / 更新 lastSavedAt（服务层不改 store）。
 *
 * 组件卸载不应调用 stop()（自动保存需跨视图存活）；仅热重载/测试或主控切换工程时停止。
 */
export function startAutosave(
  getConfig: () => ProjectConfig,
  isDirty: () => boolean,
  options: AutosaveOptions = {},
): AutosaveHandle {
  if (activeAutosave) return activeAutosave

  const delay = Number.isFinite(options.debounceMs)
    ? Math.max(0, options.debounceMs ?? AUTOSAVE_DEBOUNCE_MS)
    : AUTOSAVE_DEBOUNCE_MS
  let timer: ReturnType<typeof setTimeout> | null = null
  let stopped = false
  let lastSavedAt: number | null = null

  function cancelTimer(): void {
    if (timer !== null) {
      clearTimeout(timer)
      timer = null
    }
  }

  function saved(): void {
    if (stopped) return
    lastSavedAt = Date.now()
    options.onSaved?.(lastSavedAt)
  }

  function saveNow(): void {
    if (stopped || !isDirty()) return
    try {
      if (options.save) {
        void options.save().then(ok => { if (ok) saved() }, error => options.onError?.(error))
        return
      }
      const config = getConfig()
      if (JSON.stringify(config) === lastSavedText) return
      saveProject(config)
      saved()
    } catch (error) {
      options.onError?.(error)
    }
  }

  function schedule(): void {
    cancelTimer()
    if (stopped || !isDirty()) return
    timer = setTimeout(() => {
      timer = null
      saveNow()
    }, delay)
  }

  // 配置内容变化（dirty 已为 true 时连续编辑也会重新计时）
  const stopConfigWatch = watch(
    getConfig,
    () => {
      if (isDirty()) schedule()
    },
    { deep: true, flush: 'sync' },
  )
  // dirty 开关：变脏开始计时，变干净（手动保存/openConfig）取消待执行保存
  const stopDirtyWatch = watch(
    isDirty,
    (dirty) => {
      if (dirty) schedule()
      else cancelTimer()
    },
    { immediate: true, flush: 'sync' },
  )

  // 关闭/刷新页面前兜底落盘（localStorage 同步写，可在 beforeunload 中完成）
  const onBeforeUnload = (event: BeforeUnloadEvent) => {
    cancelTimer()
    saveNow()
    if (options.save && isDirty()) {
      event.preventDefault()
      event.returnValue = true
    }
  }
  if (typeof window !== 'undefined') {
    window.addEventListener('beforeunload', onBeforeUnload)
  }

  const handle: AutosaveHandle = {
    get active() {
      return !stopped
    },
    get lastSavedAt() {
      return lastSavedAt
    },
    stop() {
      if (stopped) return
      stopped = true
      cancelTimer()
      stopConfigWatch()
      stopDirtyWatch()
      if (typeof window !== 'undefined') {
        window.removeEventListener('beforeunload', onBeforeUnload)
      }
      if (activeAutosave === handle) activeAutosave = null
    },
    flush() {
      cancelTimer()
      saveNow()
    },
  }
  activeAutosave = handle
  return handle
}

/** 停止当前自动保存订阅（无订阅时无操作）。 */
export function stopAutosave(): void {
  activeAutosave?.stop()
}

/** 当前自动保存句柄（未启动为 null）。 */
export function currentAutosave(): AutosaveHandle | null {
  return activeAutosave
}