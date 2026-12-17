// 项目状态（Pinia）。配置模型见 types.ts；所有芯片差异来自数据层。
import { defineStore } from 'pinia'
import type {
  BleConfig,
  ClockConfig,
  Conflict,
  ConflictPolicy,
  DmaConfig,
  InterruptConfig,
  PeripheralState,
  PinAssignment,
  PinGroup,
  PinMode,
  PinParams,
  ProjectConfig,
} from '@/model/types'
import { DEFAULT_BLE_CONFIG } from '@/model/types/project'
import { getDeviceData } from '@/model/device'
import { clampIrqPriority, irqDisplayName, irqKey, normalizeInterrupts } from '@/model/irq'
import { resolveHalBackend } from '@/model/halBackend'
import { mergeClockConfig, presetToConfig } from '@/model/clock'
import { checkConflicts } from '@/model/conflicts'
import { HAL_REV } from '@/model/codegen/halRev'
import {
  createDiskProject, readDiskProject, restoreProject, saveProject, saveProjectToDisk,
  type ProjectFile,
} from '@/services/projectStorage'
import { isDesktopApp } from '@/services/desktop'
import { getRecent, listRecentDisk, touchRecent, touchRecentDisk } from '@/services/recentProjects'
import { parseProjectFile, readFileAsText } from '@/services/projectFile'

type ProjectRequest =
  | { kind: 'new'; chip: string; name: string; location?: string }
  | { kind: 'disk'; dir: string; id?: string }
  | { kind: 'file'; file: File }
  | { kind: 'recent'; id: string }
  | { kind: 'config'; config: ProjectConfig }

function blankProject(chip: string, name: string): ProjectConfig {
  if (!name.trim()) throw new Error('工程名不能为空')
  const data = getDeviceData(chip)
  return {
    version: 1, chip, projectName: name.trim(), halBackend: data.chip.halBackend,
    pins: [], groups: [], naming: { prefix: '' }, peripherals: {}, interrupts: [], dma: [],
    clock: mergeClockConfig(data.clock), features: { embassy: false, debugPrint: true },
    hal: { rev: HAL_REV }, unlockedPins: [],
  }
}

export type ViewId = 'home' | 'pinout' | 'clock' | 'peripherals' | 'project-settings'

interface PinOverwriteEntry {
  pins: string[]
  previous: { index: number; assignment: PinAssignment }[]
  memberships: { group: string; pin: string; index: number }[]
  peripheral?: { id: string; previous?: PeripheralState }
}

interface ProjectState {
  chip: string
  /** 工程级 HAL 后端：undefined = 按 chip 声明解析（resolveHalBackend）；显式值原样保留 */
  halBackend?: string
  projectName: string
  assignments: PinAssignment[]
  pinOverwriteHistory: PinOverwriteEntry[]
  groups: PinGroup[]
  prefix: string
  clock: ClockConfig | null // null = 芯片默认档
  peripherals: Record<string, PeripheralState>
  interrupts: InterruptConfig[] // M3 NVIC/PFIC
  dma: DmaConfig[] // M3 DMA 通道分配
  conflictPolicy: ConflictPolicy // M8 类别级冲突策略（缺省 safe 安全网）
  features: { embassy: boolean; debugPrint: boolean; ble: boolean } // M19.5：ble 与 embassy 独立（wchble 用协作轮询）
  /** BLE 协议栈配置（M12）：数据驱动保存，任意芯片均保留；唯一栈 wchble + Trouble。 */
  ble: BleConfig
  halRev: string
  selectedPin: string | null
  unlocked: string[] // 显式解锁的特殊引脚（NRST/SWD/OSC）
  /** 是否已打开/创建工程（M10）：false 时仅 Home 可用，左栏/标签栏其余入口禁用 */
  projectOpened: boolean
  /**
   * 已打开的视图标签（M10 文档模型，浏览器式）：初始仅 ['home']，
   * setView / 侧边栏 / 菜单打开视图时追加，closeView 关闭后移除。
   */
  openViews: ViewId[]
  /** 当前激活视图；null = 所有标签均已关闭（工作区显示占位）。 */
  activeView: ViewId | null
  /** 当前打开的外设对象页（null = Peripherals 概览/列表）。M2 对象标签页。 */
  activePeripheralId: string | null
  sessionId: number
  revision: number
  switching: boolean
  projectFile: ProjectFile | null
  dirty: boolean
  lastSavedAt: number | null
  lastExportSnapshot: Record<string, string> | null
  notifications: { id: number; text: string; level: 'info' | 'warning' | 'error' }[]
}

export const useProjectStore = defineStore('project', {
  state: (): ProjectState => ({
    chip: 'CH32V003F4P6',
    halBackend: undefined,
    projectName: 'ch32-project',
    assignments: [],
    pinOverwriteHistory: [],
    groups: [],
    prefix: '',
    clock: null,
    peripherals: {},
    interrupts: [],
    dma: [],
    conflictPolicy: { mode: 'safe' },
    features: { embassy: false, debugPrint: true, ble: false },
    ble: { ...DEFAULT_BLE_CONFIG },
    halRev: HAL_REV,
    selectedPin: null,
    unlocked: [],
    projectOpened: false,
    openViews: ['home'],
    activeView: 'home',
    activePeripheralId: null,
    sessionId: 0,
    revision: 0,
    switching: false,
    projectFile: null,
    dirty: false,
    lastSavedAt: null,
    lastExportSnapshot: null,
    notifications: [],
  }),

  getters: {
    deviceData: (s) => getDeviceData(s.chip),
    clockConfig(): ClockConfig {
      return mergeClockConfig(this.deviceData.clock, this.clock ?? undefined)
    },
    /** 生效 HAL 后端：显式值 > chip 声明默认；未知值由生成器现有错误阻止。 */
    effectiveHalBackend(): string {
      return resolveHalBackend(this, this.deviceData)
    },
    config(): ProjectConfig {
      return {
        version: 1,
        chip: this.chip,
        // M17：仅显式选择时写入 cube.json（ch32 工程保持逐字节不变）
        ...(this.halBackend ? { halBackend: this.halBackend } : {}),
        projectName: this.projectName,
        pins: this.assignments,
        groups: this.groups,
        naming: { prefix: this.prefix },
        clock: this.clockConfig,
        peripherals: this.peripherals,
        interrupts: this.interrupts,
        dma: this.dma,
        // safe 为缺省语义：不写入 cube.json，保持旧工程产物逐字节不变
        ...(this.conflictPolicy.mode !== 'safe' ? { conflictPolicy: this.conflictPolicy } : {}),
        // BLE（M12）：未启用时不写 features.ble/ble，保持无 BLE 工程产物逐字节不变
        features: this.features.ble
          ? { embassy: this.features.embassy, debugPrint: this.features.debugPrint, ble: true }
          : { embassy: this.features.embassy, debugPrint: this.features.debugPrint },
        ...(this.features.ble ? { ble: this.ble } : {}),
        hal: { rev: this.halRev },
        unlockedPins: [...this.unlocked],
      }
    },
    conflicts(): Conflict[] {
      return checkConflicts(this.config, this.deviceData, this.unlocked)
    },
    errorCount(): number {
      return this.conflicts.filter((c) => c.level === 'error').length
    },
    warningCount(): number {
      return this.conflicts.filter((c) => c.level === 'warning').length
    },
    assignmentOf(): (pin: string) => PinAssignment | undefined {
      return (pin: string) => this.assignments.find((a) => a.pin === pin)
    },
  },

  actions: {
    markDirty() {
      this.revision++
      this.dirty = true
    },

    notify(text: string, level: 'info' | 'warning' | 'error' = 'info') {
      const id = Date.now() + Math.random()
      this.notifications.push({ id, text, level })
      if (this.notifications.length > 50) this.notifications.shift()
    },

    selectPin(pin: string | null) {
      this.selectedPin = pin
    },

    setView(view: ViewId) {
      // 未打开/创建工程时只允许 Home（M10，对齐 MX2 空态）
      if (!this.projectOpened && view !== 'home') return
      // 文档模型：首次打开某视图时追加标签，已存在则不重复
      if (!this.openViews.includes(view)) this.openViews.push(view)
      this.activeView = view
    },

    /**
     * 关闭视图标签（M10 文档模型，浏览器式）。
     * - 空态（未打开工程）时 Home 不可关闭；
     * - 关闭 active 标签后优先激活右邻，其次左邻，没有邻居则 activeView = null。
     */
    closeView(view: ViewId) {
      if (!this.projectOpened && view === 'home') return
      const index = this.openViews.indexOf(view)
      if (index < 0) return
      this.openViews.splice(index, 1)
      if (this.activeView !== view) return
      // splice 后 index 处即原右邻；越界则取左邻
      this.activeView = this.openViews[index] ?? this.openViews[index - 1] ?? null
    },

    /** 标记工程已打开/创建（M10）：向导创建等不走 loadConfig 的入口调用。 */
    markProjectOpened() {
      this.projectOpened = true
    },

    /** 打开外设对象页（M2）：切到 Peripherals 视图并聚焦该实例。 */
    openPeripheral(id: string) {
      // 空态守卫：未打开工程时不可打开外设对象页（与 setView 门禁一致）
      if (!this.projectOpened) return
      this.activePeripheralId = id
      // 对象页依赖 Peripherals 视图标签，经 setView 追加/激活（对象标签本身独立管理）
      this.setView('peripherals')
    },

    /** 关闭外设对象页，回到 Peripherals 概览/列表。 */
    closePeripheral() {
      this.activePeripheralId = null
    },

    /** 配置引脚（覆盖已有配置）。调用方负责走 usePinOverwrite 确认。 */
    setPinAssignment(pin: string, mode: PinMode, opts: { label?: string; function?: string; remap?: number; params?: PinParams } = {}) {
      const existing = this.assignments.find((a) => a.pin === pin)
      const next: PinAssignment = {
        pin,
        mode,
        label: opts.label ?? existing?.label,
        function: opts.function,
        remap: opts.remap,
        params: opts.params ?? {},
      }
      if (existing) Object.assign(existing, next)
      else this.assignments.push(next)
      this.markDirty()
    },

    updatePinParams(pin: string, params: Partial<PinParams>) {
      const a = this.assignments.find((x) => x.pin === pin)
      if (!a) return
      a.params = { ...a.params, ...params }
      this.markDirty()
    },

    setPinLabel(pin: string, label: string) {
      const a = this.assignments.find((x) => x.pin === pin)
      if (!a) return
      a.label = label || undefined
      this.markDirty()
    },

    clearPin(pin: string) {
      const i = this.assignments.findIndex((a) => a.pin === pin)
      if (i >= 0) this.assignments.splice(i, 1)
      for (const g of this.groups) {
        const j = g.pins.indexOf(pin)
        if (j >= 0) g.pins.splice(j, 1)
      }
      if (this.selectedPin === pin) this.selectedPin = null
      this.markDirty()
    },

    /** 只记录受影响的引脚及分组位置。切换档位时连同实例配置一起撤回。 */
    applyPinOverwrite(pin: string | string[], apply: () => void, peripheralId?: string) {
      const pins = Array.isArray(pin) ? pin : [pin]
      const entry: PinOverwriteEntry = {
        pins,
        previous: this.assignments.flatMap((assignment, index) =>
          pins.includes(assignment.pin) ? [{ assignment, index }] : []),
        memberships: this.groups.flatMap(group => group.pins.flatMap((pin, index) =>
          pins.includes(pin) ? [{ group: group.name, pin, index }] : [])),
        peripheral: peripheralId ? { id: peripheralId, previous: this.peripherals[peripheralId] } : undefined,
      }
      const snapshot = JSON.parse(JSON.stringify(entry)) as PinOverwriteEntry
      apply()
      this.pinOverwriteHistory.push(snapshot)
      if (this.pinOverwriteHistory.length > 100) this.pinOverwriteHistory.shift()
    },

    undoPinOverwrite(): string | null {
      const entry = this.pinOverwriteHistory.pop()
      if (!entry) return null
      const keep = (pin: string) => !entry.pins.includes(pin)
      const assignments = this.assignments.filter(a => keep(a.pin))
      for (const { index, assignment } of entry.previous) assignments.splice(index, 0, assignment)
      this.assignments = assignments
      for (const group of this.groups) {
        const pins = group.pins.filter(keep)
        for (const m of entry.memberships) {
          if (m.group === group.name) pins.splice(m.index, 0, m.pin)
        }
        group.pins = pins
      }
      if (entry.peripheral) {
        const { id, previous } = entry.peripheral
        if (previous) this.peripherals[id] = previous
        else delete this.peripherals[id]
      }
      this.markDirty()
      return entry.pins.join('、')
    },

    resetPinout() {
      this.assignments = []
      this.pinOverwriteHistory = []
      this.groups = []
      this.peripherals = {}
      this.interrupts = []
      this.dma = []
      this.unlocked = []
      this.selectedPin = null
      this.activePeripheralId = null
      this.markDirty()
    },

    unlockSpecial(pin: string) {
      if (!this.unlocked.includes(pin)) this.unlocked.push(pin)
      this.markDirty()
    },

    setClock(cfg: ClockConfig) {
      this.clock = cfg
      this.markDirty()
    },

    toggleClockLock(nodeId: string) {
      const cfg = this.clockConfig
      const locked = new Set(cfg.locked ?? [])
      if (!locked.delete(nodeId)) locked.add(nodeId)
      this.setClock({ ...cfg, locked: [...locked] })
    },

    resetClock() {
      this.clock = null
      this.markDirty()
    },

    setPeripheral(id: string, state: PeripheralState) {
      this.peripherals[id] = state
      this.markDirty()
    },

    setPeripheralEnabled(id: string, enabled: boolean) {
      const cur = this.peripherals[id] ?? { enabled: false, params: {} }
      this.peripherals[id] = { ...cur, enabled }
      this.markDirty()
    },

    /** 设置/更新一条中断配置（M3 NVIC）。按规范键匹配，priority 夹取 0..15。 */
    setInterrupt(irq: string, cfg: Partial<Omit<InterruptConfig, 'irq'>>) {
      const table = this.deviceData.interrupts
      const list = normalizeInterrupts(this.interrupts, table)
      const key = irqKey(irq)
      const i = list.findIndex((x) => irqKey(x.irq) === key)
      const prev = i >= 0 ? list[i] : undefined
      const priority = clampIrqPriority(cfg.priority ?? prev?.priority ?? 0)
      const next: InterruptConfig = {
        irq: irqDisplayName(irq, table),
        enabled: cfg.enabled ?? prev?.enabled ?? true,
        priority,
      }
      if (i >= 0) list[i] = next
      else list.push(next)
      this.interrupts = list
      this.markDirty()
    },

    removeInterrupt(irq: string) {
      const key = irqKey(irq)
      this.interrupts = normalizeInterrupts(this.interrupts, this.deviceData.interrupts)
        .filter((x) => irqKey(x.irq) !== key)
      this.markDirty()
    },

    /** 设置/更新一条 DMA 分配（M3）。 */
    setDma(entry: DmaConfig) {
      const i = this.dma.findIndex((x) => x.peripheral === entry.peripheral)
      if (i >= 0) this.dma[i] = entry
      else this.dma.push(entry)
      this.markDirty()
    },

    removeDma(peripheral: string) {
      const i = this.dma.findIndex((x) => x.peripheral === peripheral)
      if (i >= 0) this.dma.splice(i, 1)
      this.markDirty()
    },

    /** 类别级冲突策略（M8，对齐 CubeMX2 Automatic Conflict Handling Rules）。 */
    setConflictPolicy(policy: ConflictPolicy) {
      this.conflictPolicy = policy
      this.markDirty()
    },

    /** 合并 BLE 配置（M12）：partial 覆盖 + dirty（字段合法性由 UI/冲突规则守卫）。 */
    setBle(partial: Partial<BleConfig>) {
      this.ble = { ...this.ble, ...partial }
      this.markDirty()
    },

    setFeatures(f: Partial<{ embassy: boolean; debugPrint: boolean; ble: boolean }>) {
      const next = { ...this.features, ...f }
      // M19.5：BLE 不再强绑 embassy（wchble 生成用协作轮询），运行时偏好独立保留。
      // 新开守卫：无 BLE 能力的芯片一律拒绝；有能力的芯片在非默认后端下可关不可新开，
      // 不自动切换 HAL 后端。旧导入（loadConfig）不受此限：启用位保留，预检由规则报错。
      if (f.ble && !this.features.ble) {
        const chipData = this.deviceData.chip
        if (!this.deviceData.peripherals.ble) {
          this.notify(`${chipData.chip} 不支持 BLE（未声明 BLE 能力），无法启用`, 'warning')
          return
        }
        if (this.effectiveHalBackend !== chipData.halBackend) {
          this.notify(
            `BLE 仅支持 ${chipData.halBackend ?? '芯片默认'} 后端（wchble + Trouble）；当前 HAL 后端为 ${this.effectiveHalBackend}，请先调整工程后端再启用 BLE（不会自动切换）`,
            'warning',
          )
          return
        }
      }
      if (f.ble && !this.features.ble && !this.clock) {
        const { clock, peripherals } = this.deviceData
        const preset = clock.presets.find((item) => item.id === peripherals.ble?.clockPreset)
        if (preset) this.clock = presetToConfig(clock, preset, this.clockConfig)
      }
      this.features = next
      this.markDirty()
    },

    setProjectName(name: string) {
      this.projectName = name
      this.markDirty()
    },

    /** 设置 HAL 后端（undefined = 回到芯片缺省解析）；显式值原样保留，未知值由生成器报错。 */
    setHalBackend(backend: string | undefined) {
      this.halBackend = backend || undefined
      this.markDirty()
    },

    setPrefix(prefix: string) {
      this.prefix = prefix
      this.markDirty()
    },

    addGroup(group: PinGroup) {
      this.groups.push(group)
      this.markDirty()
    },

    removeGroup(name: string) {
      const i = this.groups.findIndex((g) => g.name === name)
      if (i >= 0) this.groups.splice(i, 1)
      this.markDirty()
    },

    /** 所有交互入口都在旧工程保存完成后才读取或创建目标。 */
    async switchProject(request: ProjectRequest) {
      if (this.switching) throw new Error('正在切换工程，请稍候')
      this.switching = true
      const { sessionId, revision } = this
      try {
        if (this.projectOpened && this.dirty && !await this.save()) {
          throw new Error('当前工程尚未保存，已取消切换')
        }
        let config: ProjectConfig
        let file: ProjectFile | null = null
        if (request.kind === 'recent' && isDesktopApp()) {
          const id = request.id
          const entry = (await listRecentDisk()).find(e => e.id === id)
          if (!entry) throw new Error('最近工程已被移除')
          request = { kind: 'disk', dir: entry.dir, id }
        }
        if (request.kind === 'new') {
          config = blankProject(request.chip, request.name)
          if (isDesktopApp()) file = await createDiskProject(config, request.location ?? '')
        } else if (request.kind === 'disk') {
          const source = await readDiskProject(request.dir)
          config = source.config
          file = source.file
        } else if (request.kind === 'file') {
          const result = parseProjectFile(await readFileAsText(request.file))
          if ('error' in result) throw new Error(result.error)
          config = result.config
        } else {
          // 在保存旧工程之后读取最近项，避免打开保存前的旧版本。
          const snapshot = request.kind === 'recent' ? getRecent(request.id)?.config : request.config
          if (!snapshot) throw new Error('最近工程已被移除')
          const result = parseProjectFile(JSON.stringify(snapshot))
          if ('error' in result) throw new Error(result.error)
          config = result.config
        }
        if (sessionId !== this.sessionId || revision !== this.revision) {
          throw new Error('等待期间当前工程已改变，未切换工程')
        }
        this.openConfig(config, file)
        if (request.kind === 'disk' && request.id) {
          try {
            await touchRecentDisk(request.id)
          } catch (error) {
            this.notify(`工程已打开，更新最近列表失败：${String(error)}`, 'warning')
          }
        }
        this.notify(`已${request.kind === 'new' ? '创建' : '打开'} ${config.projectName}（${config.chip}）`)
      } finally {
        this.switching = false
      }
    },

    /** 只在目标已准备好时提交会话。独立配置永远不继承旧目录。 */
    openConfig(cfg: ProjectConfig, file: ProjectFile | null = null) {
      this.loadConfig(JSON.parse(JSON.stringify(cfg)))
      this.projectFile = file
      this.lastExportSnapshot = null
      this.lastSavedAt = null
      this.openViews = ['home']
      this.setView('pinout')
      this.sessionId++
      this.rememberProject()
    },

    rememberProject() {
      try {
        saveProject(this.config, this.projectFile)
        if (!this.projectFile) touchRecent(this.config)
        return true
      } catch (error) {
        this.notify(`本地快照保存失败：${String(error)}`, 'warning')
        if (!this.projectFile) this.dirty = true
        return !!this.projectFile
      }
    },

    /** 导入工程配置（兼容缺省字段）。 */
    loadConfig(cfg: Partial<ProjectConfig>) {
      if (cfg.chip) this.chip = cfg.chip
      // HAL 后端：缺省 → undefined（resolveHalBackend 按芯片声明解析）；显式值原样保留，
      // 不做旧值兼容改写（含已退役 ch58x-hal），未知值由生成器现有错误阻止。
      this.halBackend = typeof cfg.halBackend === 'string' && cfg.halBackend !== '' ? cfg.halBackend : undefined
      if (cfg.projectName) this.projectName = cfg.projectName
      this.assignments = (cfg.pins ?? []).map((p) => ({ ...p, params: p.params ?? {} }))
      this.pinOverwriteHistory = []
      this.groups = cfg.groups ?? []
      this.prefix = cfg.naming?.prefix ?? ''
      this.clock = cfg.clock ?? null
      this.peripherals = cfg.peripherals ?? {}
      this.interrupts = normalizeInterrupts(
        Array.isArray(cfg.interrupts) ? cfg.interrupts : [],
        this.deviceData.interrupts,
      )
      this.dma = Array.isArray(cfg.dma) ? cfg.dma : []
      this.conflictPolicy = cfg.conflictPolicy ?? { mode: 'safe' }
      this.features = { embassy: false, debugPrint: true, ble: false, ...(cfg.features ?? {}) }
      // BLE 配置：缺省回退 DEFAULT_BLE_CONFIG；已声明字段原样合并，不做旧值兼容改写。
      this.ble = cfg.ble ? { ...DEFAULT_BLE_CONFIG, ...cfg.ble } : { ...DEFAULT_BLE_CONFIG }
      this.halRev = cfg.hal?.rev ?? HAL_REV
      // 旧工程缺 unlockedPins 时置空；运行时数据可能被手改，过滤掉非字符串
      this.unlocked = Array.isArray(cfg.unlockedPins)
        ? cfg.unlockedPins.filter((p): p is string => typeof p === 'string')
        : []
      this.selectedPin = null
      this.activePeripheralId = null
      this.dirty = false
      this.revision++
      this.projectOpened = true
    },

    switchDevice(chip: string) {
      const opened = this.projectOpened
      this.loadConfig(blankProject(chip, this.projectName))
      this.projectOpened = opened
      this.projectFile = null
      this.lastSavedAt = null
      this.lastExportSnapshot = null
      this.sessionId++
      this.markDirty()
    },

    /** 快照与目标在入队前固定，只有仍属当前工程、当前版本的成功写入才能清脏。 */
    async save(newName?: string): Promise<boolean> {
      if (!this.projectOpened) return false
      const { sessionId, revision, projectFile } = this
      try {
        if (projectFile) {
          const snapshot: ProjectConfig = JSON.parse(JSON.stringify(this.config))
          if (newName) snapshot.projectName = newName
          await saveProjectToDisk(snapshot, projectFile)
        }
        if (sessionId !== this.sessionId || revision !== this.revision) return false
        // 仅在写入成功后提交标题，失败时不污染原工程及撤回栈。
        if (newName && this.projectName !== newName) this.setProjectName(newName)
        if (!this.rememberProject()) return false
        this.dirty = false
        this.lastSavedAt = Date.now()
        return true
      } catch (error) {
        if (sessionId === this.sessionId) this.notify(`保存失败：${String(error)}`, 'error')
        return false
      }
    },

    restore(): boolean {
      const source = restoreProject(message => this.notify(`恢复工程失败：${message}`, 'error'))
      if (!source) return false
      this.openConfig(source.config, source.file)
      return true
    },

    setExportSnapshot(files: Record<string, string>) {
      this.lastExportSnapshot = files
    },
  },
})
