// M21.1 生成流程生命周期回归：
// - 预览后配置/选择/策略/目录/模式/工程切换使旧确认失效，禁止继续写盘/错设快照；
// - 确认写入前复核磁盘，计划变化需重新确认；
// - 读取失败中止目录导出并提示 ZIP（不再有「不可读仍全量写入」的文案）；
// - 异步竞态与组件卸载期间不写盘、不更新快照/报告；
// - 过期手改文件（obsolete）逐文件保留/显式删除，默认保留且不受批量 overwrite 影响。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createPinia, setActivePinia } from 'pinia'
import { createSSRApp, effectScope, h } from 'vue'
import type { EffectScope, SetupContext } from 'vue'
import { renderToString } from '@vue/server-renderer'
import type { ExportPlanEntry, ProjectConfig } from '@/model/types'
import type { GroupDefaults, ExportPlanSummary } from '@/services/exportPlan'
import type {
  ConflictResolutions,
  FolderExportInspection,
  FolderExportResult,
  FolderExportTarget,
  FolderWriteOptions,
  PreparedExport,
  ZipExportResult,
} from '@/services/projectExport'
import {
  effectiveResolutions,
  FOLDER_UNREADABLE_MESSAGE,
  useGenerationFlow,
} from '@/components/codegen/useGenerationFlow'
import { useProjectStore } from '@/controllers/project'
import ExportPlanPreview from '@/components/codegen/ExportPlanPreview.vue'
import ConflictRules from '@/components/codegen/ConflictRules.vue'

const mocks = vi.hoisted(() => ({
  pickExportFolder: vi.fn<() => Promise<FolderExportTarget | null>>(),
  prepareExport: vi.fn<
    (config: ProjectConfig, data: unknown, selection: unknown, includeMain: boolean) => Promise<PreparedExport>
  >(),
  exportAsZip: vi.fn<(prepared: PreparedExport, projectName: string) => Promise<ZipExportResult | null>>(),
}))

vi.mock('@/model/preflight', () => ({
  preflight: () => ({ errors: [], warnings: [] }),
}))

vi.mock('@/services/projectExport', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/services/projectExport')>()
  return {
    ...actual,
    supportsFolderExport: () => true,
    folderExportHint: () => '',
    pickExportFolder: () => mocks.pickExportFolder(),
    prepareExport: (config: ProjectConfig, data: unknown, selection: unknown, includeMain: boolean) =>
      mocks.prepareExport(config, data, selection, includeMain),
    exportAsZip: (prepared: PreparedExport, projectName: string) =>
      mocks.exportAsZip(prepared, projectName),
  }
})

type Flow = ReturnType<typeof useGenerationFlow>

const scopes: EffectScope[] = []

function setupFlow() {
  const scope = effectScope()
  scopes.push(scope)
  let flow!: Flow
  scope.run(() => {
    flow = useGenerationFlow()
  })
  const store = useProjectStore()
  return { store, flow, scope }
}

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason?: unknown) => void
  const promise = new Promise<T>((res, rej) => {
    resolve = res
    reject = rej
  })
  return { promise, resolve, reject }
}

async function tick(times = 6) {
  for (let i = 0; i < times; i++) await Promise.resolve()
}

function preparedOf(config: ProjectConfig): PreparedExport {
  return {
    files: [],
    vendorEntries: [],
    snapshot: { 'src/generated/pins.rs': `${config.projectName}-pins` },
    config,
  }
}

function conflictEntry(path: string, over: Partial<ExportPlanEntry> = {}): ExportPlanEntry {
  return { path, group: 'generated', action: 'conflict', resolution: 'skip', ...over }
}

function inspectionOf(
  plan: ExportPlanEntry[],
  over: Partial<FolderExportInspection> = {},
): FolderExportInspection {
  const summary: ExportPlanSummary = { create: 0, update: 0, unchanged: 0, delete: 0, conflict: 0 }
  for (const entry of plan) summary[entry.action] += 1
  return {
    plan,
    summary,
    disk: {},
    readable: true,
    manifestFound: false,
    manifest: null,
    ...over,
  }
}

function writeResult(root: string): FolderExportResult {
  return {
    root,
    readable: true,
    written: 1,
    actualWrites: [],
    actualDeletes: [],
    deleted: 0,
    skipped: 0,
    backedUp: 0,
    manifestWritten: true,
    summary: { create: 0, update: 0, unchanged: 0, delete: 0, conflict: 0 },
  }
}

function makeTarget(root: string) {
  const inspect = vi.fn<
    (
      prepared: PreparedExport,
      options?: { groupDefaults?: GroupDefaults },
    ) => Promise<FolderExportInspection>
  >()
  const write = vi.fn<
    (prepared: PreparedExport, options?: FolderWriteOptions) => Promise<FolderExportResult>
  >()
  inspect.mockResolvedValue(inspectionOf([]))
  write.mockResolvedValue(writeResult(root))
  const target: FolderExportTarget = { root, inspect, write }
  return { target, inspect, write }
}

beforeEach(() => {
  setActivePinia(createPinia())
  vi.clearAllMocks()
  mocks.pickExportFolder.mockResolvedValue(null)
  mocks.exportAsZip.mockResolvedValue({ written: 1, manifestWritten: true })
  mocks.prepareExport.mockImplementation(async (config) => preparedOf(config))
})

afterEach(() => {
  while (scopes.length > 0) scopes.pop()?.stop()
  vi.restoreAllMocks()
})

describe('预览生命周期：任何流程变更都作废旧确认', () => {
  const mutations: {
    name: string
    mutate: (ctx: { store: ReturnType<typeof useProjectStore>; flow: Flow }) => void
  }[] = [
    { name: '配置变更', mutate: ({ store }) => store.setPrefix('led') },
    { name: '选择项变更', mutate: ({ flow }) => (flow.selection.usart = false) },
    { name: '包含 main 变更', mutate: ({ flow }) => (flow.includeMain.value = false) },
    { name: '冲突策略变更', mutate: ({ store }) => store.setConflictPolicy({ mode: 'update' }) },
    { name: '目标目录变更', mutate: ({ flow }) => (flow.folderTarget.value = makeTarget('/other').target) },
    { name: '导出模式变更', mutate: ({ flow }) => (flow.exportMode.value = 'zip') },
    { name: '工程会话切换', mutate: ({ store }) => (store.sessionId += 1) },
  ]

  for (const item of mutations) {
    it(`${item.name} → 预览作废且旧确认不再写盘/不设快照`, async () => {
      const { target, inspect, write } = makeTarget('/proj')
      inspect.mockResolvedValue(inspectionOf([conflictEntry('src/generated/usart.rs')]))
      const { store, flow } = setupFlow()
      flow.exportMode.value = 'folder'
      flow.folderTarget.value = target
      await flow.generate()
      expect(flow.pendingFolder.value).not.toBeNull()

      item.mutate({ store, flow })
      expect(flow.pendingFolder.value).toBeNull()
      await flow.confirmFolderWrite()
      expect(write).not.toHaveBeenCalled()
      expect(store.lastExportSnapshot).toBeNull()
      expect(flow.report.value).toBeNull()
    })
  }
})

describe('确认写入前复核磁盘与读取失败', () => {
  it('预览时目录不可读：中止导出、不写盘、不设快照，提示改用 ZIP', async () => {
    const { target, inspect, write } = makeTarget('/proj')
    inspect.mockResolvedValue(inspectionOf([], { readable: false }))
    const { store, flow } = setupFlow()
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    await flow.generate()

    expect(flow.pendingFolder.value).toBeNull()
    expect(flow.folderError.value).toBe(FOLDER_UNREADABLE_MESSAGE)
    expect(flow.folderError.value).toContain('ZIP')
    expect(store.notifications.some((n) => n.level === 'error' && n.text.includes('ZIP'))).toBe(true)
    expect(write).not.toHaveBeenCalled()
    expect(store.lastExportSnapshot).toBeNull()
    expect(flow.report.value).toBeNull()
  })

  it('重新生成同一配置且无冲突：旧预览被清理，旧确认不可再执行', async () => {
    const { target, inspect, write } = makeTarget('/proj')
    const plan = [conflictEntry('src/generated/usart.rs')]
    inspect.mockResolvedValueOnce(inspectionOf(plan)).mockResolvedValueOnce(inspectionOf([]))
    const { store, flow } = setupFlow()
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    await flow.generate()
    expect(flow.pendingFolder.value).not.toBeNull()

    await flow.generate()
    expect(write).toHaveBeenCalledTimes(1)
    expect(flow.pendingFolder.value).toBeNull()
    expect(flow.resolutions.value).toEqual({})
    expect(store.lastExportSnapshot).not.toBeNull()
  })

  it('服务层读取失败直接抛错：同样中止导出并提示 ZIP', async () => {
    const { target, inspect, write } = makeTarget('/proj')
    inspect.mockRejectedValue(new Error('read failed'))
    const { store, flow } = setupFlow()
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    await flow.generate()
    expect(flow.pendingFolder.value).toBeNull()
    expect(flow.folderError.value).toContain('ZIP')
    expect(write).not.toHaveBeenCalled()
    expect(store.lastExportSnapshot).toBeNull()
  })
})

describe('异步竞态与卸载', () => {
  it('确认写入期间卸载：完成回调不更新快照/报告', async () => {
    const { target, inspect, write } = makeTarget('/proj')
    const plan = [conflictEntry('src/generated/usart.rs')]
    inspect.mockResolvedValueOnce(inspectionOf(plan))
    const writeDeferred = deferred<FolderExportResult>()
    write.mockReturnValueOnce(writeDeferred.promise)
    const { store, flow, scope } = setupFlow()
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    await flow.generate()

    const running = flow.confirmFolderWrite()
    await tick()
    expect(write).toHaveBeenCalledTimes(1)
    scope.stop()
    writeDeferred.resolve(writeResult('/proj'))
    await running
    expect(store.lastExportSnapshot).toBeNull()
    expect(flow.report.value).toBeNull()
  })

  it('ZIP 准备期间卸载：不触发保存、不设快照', async () => {
    const prep = deferred<PreparedExport>()
    mocks.prepareExport.mockReturnValueOnce(prep.promise)
    const { store, flow, scope } = setupFlow()
    const running = flow.generate()
    await tick()
    expect(mocks.prepareExport).toHaveBeenCalledTimes(1)
    scope.stop()
    prep.resolve(preparedOf(store.config))
    await running
    expect(mocks.exportAsZip).not.toHaveBeenCalled()
    expect(store.lastExportSnapshot).toBeNull()
    expect(flow.report.value).toBeNull()
  })

  it('ZIP 准备期间切换工程：不触发保存框、不设快照', async () => {
    const prep = deferred<PreparedExport>()
    mocks.prepareExport.mockReturnValueOnce(prep.promise)
    const { store, flow } = setupFlow()
    const running = flow.generate()
    await tick()
    store.sessionId += 1
    prep.resolve(preparedOf(store.config))
    await running
    expect(mocks.exportAsZip).not.toHaveBeenCalled()
    expect(store.lastExportSnapshot).toBeNull()
    expect(flow.report.value).toBeNull()
  })

  it('ZIP 保存途中切换工程：完成回调不把旧快照写入新工程', async () => {
    const zipDeferred = deferred<ZipExportResult | null>()
    mocks.exportAsZip.mockReturnValueOnce(zipDeferred.promise)
    const { store, flow } = setupFlow()
    const running = flow.generate()
    await tick()
    expect(mocks.exportAsZip).toHaveBeenCalledTimes(1)
    store.sessionId += 1
    zipDeferred.resolve({ written: 1, manifestWritten: true })
    await running
    expect(store.lastExportSnapshot).toBeNull()
    expect(flow.report.value).toBeNull()
  })

  it('目录读取期间卸载：不创建预览、不写盘', async () => {
    const { target, inspect, write } = makeTarget('/proj')
    const inspectDeferred = deferred<FolderExportInspection>()
    inspect.mockReturnValueOnce(inspectDeferred.promise)
    const { store, flow, scope } = setupFlow()
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    const running = flow.generate()
    await tick()
    scope.stop()
    inspectDeferred.resolve(inspectionOf([conflictEntry('src/generated/usart.rs')]))
    await running
    expect(flow.pendingFolder.value).toBeNull()
    expect(write).not.toHaveBeenCalled()
    expect(store.lastExportSnapshot).toBeNull()
  })

  it('连续两次选目录：旧对话框结果不覆盖新目标', async () => {
    const d1 = deferred<FolderExportTarget | null>()
    const d2 = deferred<FolderExportTarget | null>()
    mocks.pickExportFolder.mockReturnValueOnce(d1.promise).mockReturnValueOnce(d2.promise)
    const { flow } = setupFlow()
    const p1 = flow.pickFolder()
    const p2 = flow.pickFolder()
    const targetB = makeTarget('/b').target
    const targetA = makeTarget('/a').target
    d2.resolve(targetB)
    await tick()
    d1.resolve(targetA)
    await Promise.all([p1, p2])
    expect(flow.folderTarget.value?.root).toBe('/b')
    expect(flow.exportMode.value).toBe('folder')
  })

  it('选目录期间切换工程：丢弃旧目录选择', async () => {
    const picked = deferred<FolderExportTarget | null>()
    mocks.pickExportFolder.mockReturnValueOnce(picked.promise)
    const { store, flow } = setupFlow()
    const running = flow.pickFolder()
    await tick()
    store.sessionId += 1
    picked.resolve(makeTarget('/old').target)
    await running
    expect(flow.folderTarget.value).toBeNull()
  })

  it('正常 ZIP 导出仍会设置快照并生成报告', async () => {
    const { store, flow } = setupFlow()
    await flow.generate()
    expect(mocks.exportAsZip).toHaveBeenCalledTimes(1)
    expect(store.lastExportSnapshot).toEqual(preparedOf(store.config).snapshot)
    expect(flow.report.value?.mode).toBe('zip')
  })
})

describe('过期手改文件（obsolete）：默认保留，仅显式删除', () => {
  const obsoleteA = 'src/generated/usart.rs'
  const obsoleteB = 'src/generated/spi.rs'

  it('effectiveResolutions：过期项只接受显式 overwrite，其余强制 skip', () => {
    const plan: ExportPlanEntry[] = [
      { ...conflictEntry(obsoleteA), obsolete: true },
      { ...conflictEntry(obsoleteB), obsolete: true },
      conflictEntry('cube.json', { group: 'project_file' }),
    ]
    expect(effectiveResolutions(plan, undefined)).toEqual({
      [obsoleteA]: 'skip',
      [obsoleteB]: 'skip',
    })
    expect(
      effectiveResolutions(plan, {
        [obsoleteA]: 'overwrite',
        [obsoleteB]: 'backup',
        'cube.json': 'overwrite',
      }),
    ).toEqual({
      [obsoleteA]: 'overwrite',
      [obsoleteB]: 'skip',
      'cube.json': 'overwrite',
    })
  })

  it('写盘传 resolutions[path]=overwrite 才删除；批量 overwrite 策略不误删其它过期文件', async () => {
    const plan: ExportPlanEntry[] = [
      { ...conflictEntry(obsoleteA), obsolete: true },
      { ...conflictEntry(obsoleteB), obsolete: true },
      conflictEntry('cube.json', { group: 'project_file' }),
    ]
    const { target, inspect, write } = makeTarget('/proj')
    inspect.mockResolvedValue(inspectionOf(plan))
    write.mockResolvedValue({ ...writeResult('/proj'), actualDeletes: [obsoleteA], actualWrites: ['cube.json'] })
    const { store, flow } = setupFlow()
    store.setConflictPolicy({ mode: 'update' })
    flow.exportMode.value = 'folder'
    flow.folderTarget.value = target
    await flow.generate()
    expect(flow.pendingFolder.value).not.toBeNull()

    flow.resolutions.value = { [obsoleteA]: 'overwrite' } as ConflictResolutions
    await flow.confirmFolderWrite()
    expect(write).toHaveBeenCalledTimes(1)
    const [, options] = write.mock.calls[0]
    expect(options?.resolutions).toEqual({
      [obsoleteA]: 'overwrite',
      [obsoleteB]: 'skip',
    })
    expect(options?.groupDefaults).toEqual({
      generated: 'overwrite',
      project_file: 'overwrite',
      pack: 'overwrite',
    })
    expect(flow.pendingFolder.value).toBeNull()
    expect(flow.report.value?.mode).toBe('folder')
    expect(flow.report.value?.files).toEqual([
      { path: obsoleteA, action: 'delete' },
      { path: obsoleteB, action: 'unchanged' },
      { path: 'cube.json', action: 'update' },
    ])
  })
})

describe('界面文案与逐项选择', () => {
  function stub(tag: string) {
    return {
      inheritAttrs: false,
      setup(_props: Record<string, unknown>, { slots }: SetupContext) {
        return () => h(tag, {}, slots.default ? slots.default() : [])
      },
    }
  }

  const alertStub = {
    props: ['title'],
    setup(props: { title?: string }) {
      return () => h('div', { class: 'alert' }, props.title)
    },
  }
  const collapseItemStub = {
    props: ['title', 'name'],
    setup(props: { title?: string }, { slots }: SetupContext) {
      return () => h('section', [h('h4', props.title), slots.default?.()])
    },
  }
  const optionStub = {
    props: ['label', 'value'],
    setup(props: { label?: string }) {
      return () => h('span', props.label)
    },
  }

  it('ExportPlanPreview：不可读提示改为中止并引导 ZIP，不再提全量写入', async () => {
    const app = createSSRApp(ExportPlanPreview, {
      plan: [{ ...conflictEntry('src/generated/usart.rs'), obsolete: true }],
      summary: { create: 0, update: 0, unchanged: 0, delete: 0, conflict: 1 },
      readable: false,
      manifestFound: false,
    })
    app.component('el-alert', alertStub)
    app.component('el-tag', stub('span'))
    app.component('el-collapse', stub('div'))
    app.component('el-collapse-item', collapseItemStub)
    const html = await renderToString(app)
    expect(html).toContain('ZIP')
    expect(html).toContain('已中止目录导出')
    expect(html).not.toContain('全量写入')
    expect(html).not.toContain('退化为')
    expect(html).toContain('过期手改文件')
  })

  it('ConflictRules：过期项仅提供保留/显式删除，默认保留', async () => {
    const app = createSSRApp(ConflictRules, {
      conflicts: [{ ...conflictEntry('src/generated/usart.rs'), obsolete: true }],
      modelValue: {},
    })
    app.component('el-tag', stub('span'))
    app.component('el-select', stub('div'))
    app.component('el-option', optionStub)
    const html = await renderToString(app)
    expect(html).toContain('过期手改文件')
    expect(html).toContain('保留（不删除，默认）')
    expect(html).toContain('删除该文件（显式确认）')
    expect(html).not.toContain('备份后覆盖')
    expect(html).toContain('不受类别级冲突策略影响')
  })

  it('ConflictRules：普通冲突仍提供完整处理选项', async () => {
    const app = createSSRApp(ConflictRules, {
      conflicts: [conflictEntry('cube.json', { group: 'project_file' })],
      modelValue: {},
    })
    app.component('el-tag', stub('span'))
    app.component('el-select', stub('div'))
    app.component('el-option', optionStub)
    const html = await renderToString(app)
    expect(html).toContain('跳过（保留现状）')
    expect(html).toContain('备份后覆盖（生成 .bak）')
    expect(html).not.toContain('保留（不删除，默认）')
  })
})
