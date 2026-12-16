// M21.1 目录导出安全回归（审查报告第 1、2 项）：
// - 目录读取失败必须中止导出（浏览器 / 桌面），不得退化为「全量创建」；
// - 写前重新读盘核对：预览后新出现的用户入口零覆盖、零删除；
// - 跳过冲突保留生成器最后一次实际写入的基线（无历史则不认领），连续两次导出不吞掉手改 cube.json；
// - 过期 generated 手改 → conflict+obsolete，默认保留，仅显式 overwrite 才删除；
// - 不信任清单：伪造 generated 组不得删除用户入口 / 备份；已有 .bak 永不覆盖；
// - 删除失败直接中止，清单不更新；清单最后更新；
// - 结果返回 actualWrites/actualDeletes；桌面新建文件（含备份）标记 createNew；
// - prepareExport 深拷贝 config；includeMain=false 保留 H417 xtask。
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { reactive } from 'vue'
import type { ExportManifest, FileGroup, ProjectConfig } from '@/model/types'
import { DEFAULT_SELECTION } from '@/model/types'
import { MANIFEST_PATH, hashContent, parseManifest, serializeManifest } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import {
  ExportBlockedError,
  pickExportFolder,
  planFolderExecution,
  prepareExport,
  type PreparedExport,
} from '@/services/projectExport'
import {
  isDesktopApp,
  pickFolderNative,
  readFolderNative,
  removeFileNative,
  writeFolderNative,
} from '@/services/desktop'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

vi.mock('@/services/desktop', () => ({
  isDesktopApp: vi.fn(() => true),
  pickFolderNative: vi.fn(async () => '/proj'),
  readFolderNative: vi.fn(async () => []),
  writeFolderNative: vi.fn(async () => 0),
  removeFileNative: vi.fn(async () => undefined),
  saveFileNative: vi.fn(async () => true),
}))

const CONFIG: ProjectConfig = {
  version: 1,
  chip: 'CH32V003F4P6',
  projectName: 'm21-safety',
  pins: [],
  naming: { prefix: '' },
  features: { embassy: false, debugPrint: true },
  hal: { rev: 'a0863eb' },
}

/** 最小 PreparedExport（write 流程只读 files/vendorEntries/config）。 */
function preparedOf(files: { path: string; group: FileGroup; content: string }[]): PreparedExport {
  return {
    files: files.map((f) => ({ path: f.path, group: f.group, content: f.content })),
    vendorEntries: [],
    snapshot: {},
    config: CONFIG,
  }
}

const PINS = { path: 'src/generated/pins.rs', group: 'generated' as const, content: 'pins v2' }
const CUBE = { path: 'cube.json', group: 'project_file' as const, content: 'cube v2' }
const MAIN = { path: 'src/main.rs', group: 'user_code' as const, content: 'generated main' }

/** 构造与给定内容一致的 manifest（真实哈希）。 */
async function manifestOf(
  entries: { path: string; group: FileGroup; data: string }[],
): Promise<ExportManifest> {
  return {
    version: 1,
    generator: { name: 'ch32-rs-CubeMX-test', version: '0.1.0' },
    timestamp: '2026-12-16T00:00:00.000Z',
    configHash: 'test-config-hash',
    files: await Promise.all(
      entries.map(async (e) => ({ path: e.path, group: e.group, sha256: await hashContent(e.data) })),
    ),
  }
}

/** 桌面端内存磁盘：read/write/remove 全部落到同一个 Map，模拟真实目录状态。 */
function stubDesktopDisk(initial: Record<string, string>) {
  const disk = new Map(Object.entries(initial))
  vi.mocked(readFolderNative).mockImplementation(async () =>
    [...disk].map(([path, data]) => ({ path, data: new TextEncoder().encode(data) })),
  )
  vi.mocked(writeFolderNative).mockImplementation(async (_root, files) => {
    for (const f of files) {
      disk.set(f.path, typeof f.data === 'string' ? f.data : new TextDecoder().decode(f.data))
    }
    return files.length
  })
  vi.mocked(removeFileNative).mockImplementation(async (_root, path) => {
    disk.delete(path)
  })
  return disk
}

/** 浏览器内存目录（File System Access 最小实现）：支持递归读 / 建目录写 / 删除。 */
function stubBrowserDisk(
  initial: Record<string, string>,
  opts: { failRead?: boolean; failRemove?: boolean } = {},
) {
  const data = new Map(Object.entries(initial))
  const notFound = () => Object.assign(new Error('not found'), { name: 'NotFoundError' })
  class FileHandle {
    constructor(private path: string, readonly name: string) {}
    async getFile() {
      const text = data.get(this.path) ?? ''
      return { arrayBuffer: async () => new TextEncoder().encode(text).buffer }
    }
    async createWritable() {
      const chunks: string[] = []
      return {
        write: async (d: string | Uint8Array) => {
          chunks.push(typeof d === 'string' ? d : new TextDecoder().decode(d))
        },
        close: async () => {
          data.set(this.path, chunks.join(''))
        },
      }
    }
  }
  class Dir {
    constructor(readonly prefix: string) {}
    get name() {
      return this.prefix.split('/').filter(Boolean).pop() ?? 'root'
    }
    async *values(): AsyncIterableIterator<unknown> {
      if (opts.failRead) throw new Error('read denied')
      const seen = new Set<string>()
      for (const p of [...data.keys()]) {
        if (!p.startsWith(this.prefix)) continue
        const rest = p.slice(this.prefix.length)
        const seg = rest.split('/')[0]
        if (seen.has(seg)) continue
        seen.add(seg)
        yield rest.includes('/') ? new Dir(`${this.prefix}${seg}/`) : new FileHandle(p, seg)
      }
    }
    async getDirectoryHandle(name: string, o?: { create?: boolean }) {
      const prefix = `${this.prefix}${name}/`
      if (!o?.create && ![...data.keys()].some((p) => p.startsWith(prefix))) throw notFound()
      return new Dir(prefix)
    }
    async getFileHandle(name: string, o?: { create?: boolean }) {
      const path = this.prefix + name
      if (!o?.create && !data.has(path)) throw notFound()
      return new FileHandle(path, name)
    }
    async removeEntry(name: string) {
      if (opts.failRemove) throw new Error('remove denied')
      const path = this.prefix + name
      if (!data.has(path)) throw notFound()
      data.delete(path)
    }
  }
  vi.stubGlobal('window', { showDirectoryPicker: async () => new Dir('') })
  return data
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.mocked(isDesktopApp).mockReturnValue(true)
  vi.mocked(pickFolderNative).mockResolvedValue('/proj')
})
afterEach(() => vi.unstubAllGlobals())

describe('报告 1：目录读取失败必须中止（不得全量创建）', () => {
  it('桌面 inspect 读失败 → ExportBlockedError 并提示 ZIP，零写入', async () => {
    stubDesktopDisk({ 'src/main.rs': 'user main' })
    vi.mocked(readFolderNative).mockRejectedValue(new Error('EIO'))
    const target = await pickExportFolder()
    await expect(target!.inspect(preparedOf([MAIN, PINS]))).rejects.toThrow(ExportBlockedError)
    await expect(target!.inspect(preparedOf([MAIN, PINS]))).rejects.toThrow(/ZIP/)
    expect(writeFolderNative).not.toHaveBeenCalled()
    expect(removeFileNative).not.toHaveBeenCalled()
  })

  it('桌面 write 读失败 → 中止，即使传入了预览快照也不采信', async () => {
    stubDesktopDisk({ 'src/main.rs': 'user main' })
    const target = await pickExportFolder()
    const prepared = preparedOf([MAIN, PINS])
    const inspection = await target!.inspect(prepared)
    vi.mocked(readFolderNative).mockRejectedValue(new Error('EIO'))
    await expect(
      target!.write(prepared, {
        plan: inspection.plan,
        disk: inspection.disk,
      }),
    ).rejects.toThrow(ExportBlockedError)
    expect(writeFolderNative).not.toHaveBeenCalled()
    expect(removeFileNative).not.toHaveBeenCalled()
  })

  it('浏览器 inspect / write 读失败 → 同样中止，目录零改动', async () => {
    vi.mocked(isDesktopApp).mockReturnValue(false)
    const data = stubBrowserDisk({ 'src/main.rs': 'user main' }, { failRead: true })
    const target = await pickExportFolder()
    const prepared = preparedOf([MAIN, PINS])
    await expect(target!.inspect(prepared)).rejects.toThrow(/ZIP/)
    await expect(target!.write(prepared)).rejects.toThrow(ExportBlockedError)
    expect(data.get('src/main.rs')).toBe('user main')
    expect(data.size).toBe(1)
  })
})

describe('报告 1：写前重新读盘核对（预览后新增入口零覆盖零删除）', () => {
  it('桌面：预览后出现 main.rs 与手改 cube.json，write 仍保留两者', async () => {
    const disk = stubDesktopDisk({})
    const target = await pickExportFolder()
    const prepared = preparedOf([MAIN, CUBE, PINS])
    const inspection = await target!.inspect(prepared)
    expect(inspection.summary.create).toBe(3)
    // 预览之后用户放入了自己的入口和手改配置
    disk.set('src/main.rs', 'user main')
    disk.set('cube.json', 'user cube')
    await expect(target!.write(prepared, inspection)).rejects.toThrow('重新预览')
    expect(disk.get('src/main.rs')).toBe('user main')
    expect(disk.get('cube.json')).toBe('user cube')
    expect(writeFolderNative).not.toHaveBeenCalled()
    expect(removeFileNative).not.toHaveBeenCalled()
  })

  it('浏览器：预览后新增 main.rs，write 重新读盘后保留', async () => {
    vi.mocked(isDesktopApp).mockReturnValue(false)
    const data = stubBrowserDisk({})
    const target = await pickExportFolder()
    const prepared = preparedOf([MAIN, PINS])
    const inspection = await target!.inspect(prepared)
    data.set('src/main.rs', 'user main')
    await expect(target!.write(prepared, inspection)).rejects.toThrow('重新预览')
    expect(data.get('src/main.rs')).toBe('user main')
    expect(data.size).toBe(1)
  })

  it('两次同为冲突，文件内容变化后仍要重新确认', async () => {
    const disk = stubDesktopDisk({ 'cube.json': 'v1' })
    const target = await pickExportFolder()
    const prepared = preparedOf([CUBE])
    const preview = await target!.inspect(prepared)
    disk.set('cube.json', 'v2')
    await expect(target!.write(prepared, {
      ...preview, resolutions: { 'cube.json': 'overwrite' },
    })).rejects.toThrow('重新预览')
    expect(writeFolderNative).not.toHaveBeenCalled()
  })

  it('异步核对过程中工程已切换，首次写入前中止', async () => {
    stubDesktopDisk({})
    const target = await pickExportFolder()
    await expect(target!.write(preparedOf([MAIN]), { isCurrent: () => false })).rejects.toThrow('预览已失效')
    expect(writeFolderNative).not.toHaveBeenCalled()
  })

  it('能深拷贝响应式配置，准备后不受编辑影响', async () => {
    const config = reactive(JSON.parse(JSON.stringify(CONFIG))) as ProjectConfig
    const prepared = await prepareExport(config, getDeviceData(config.chip), { ...DEFAULT_SELECTION, vendorHal: false }, true)
    config.naming.prefix = 'later'
    expect(prepared.config.naming.prefix).toBe('')
  })
})

describe('报告 2：跳过冲突保留旧基线，连续两次导出不吞手改 cube.json', () => {
  it('无清单：第一轮 skip 不认领用户内容，第二轮仍 conflict 不覆盖', async () => {
    const disk = stubDesktopDisk({ 'cube.json': 'user cube' })
    const target = await pickExportFolder()
    const prepared = preparedOf([CUBE, PINS])
    const r1 = await target!.write(prepared)
    expect(disk.get('cube.json')).toBe('user cube')
    const m1 = parseManifest(disk.get(MANIFEST_PATH)!)
    expect(m1!.files.find((f) => f.path === 'cube.json')).toBeUndefined()
    const r2 = await target!.write(prepared)
    expect(r2.summary.conflict).toBeGreaterThanOrEqual(1)
    expect(disk.get('cube.json')).toBe('user cube')
    const m2 = parseManifest(disk.get(MANIFEST_PATH)!)
    expect(m2!.files.find((f) => f.path === 'cube.json')).toBeUndefined()
    expect(r1.written).toBe(1) // 只有 pins.rs
  })

  it('有清单：skip 保留生成器旧哈希，第二轮仍是 conflict 而非 update', async () => {
    const manifest = await manifestOf([{ path: 'cube.json', group: 'project_file', data: 'cube v1' }])
    const disk = stubDesktopDisk({ 'cube.json': 'user cube', [MANIFEST_PATH]: serializeManifest(manifest) })
    const target = await pickExportFolder()
    const prepared = preparedOf([CUBE])
    const r1 = await target!.write(prepared)
    expect(r1.summary.conflict).toBe(1)
    const m1 = parseManifest(disk.get(MANIFEST_PATH)!)
    expect(m1!.files.find((f) => f.path === 'cube.json')?.sha256).toBe(await hashContent('cube v1'))
    const r2 = await target!.write(prepared)
    expect(r2.summary.conflict).toBe(1)
    expect(r2.summary.update).toBe(0)
    expect(disk.get('cube.json')).toBe('user cube')
  })

  it('文件已不存在：清单旧条目不阻塞，按 create 正常写入', async () => {
    const manifest = await manifestOf([{ path: 'cube.json', group: 'project_file', data: 'cube v1' }])
    const disk = stubDesktopDisk({ [MANIFEST_PATH]: serializeManifest(manifest) })
    const target = await pickExportFolder()
    const result = await target!.write(preparedOf([CUBE]))
    expect(result.written).toBe(1)
    expect(disk.get('cube.json')).toBe('cube v2')
  })
})

describe('报告 2：过期 generated 手改默认保留，仅显式 overwrite 删除', () => {
  const USART = 'src/generated/usart.rs'

  async function obsoleteSetup() {
    const manifest = await manifestOf([{ path: USART, group: 'generated', data: 'usart v1' }])
    const disk = stubDesktopDisk({ [USART]: 'user edited usart', [MANIFEST_PATH]: serializeManifest(manifest) })
    const target = await pickExportFolder()
    return { disk, target: target!, prepared: preparedOf([PINS]) }
  }

  it('手改过期文件 → conflict+obsolete，默认不删且清单保留旧条目（连续两轮）', async () => {
    const { disk, target, prepared } = await obsoleteSetup()
    for (let round = 0; round < 2; round++) {
      const result = await target.write(prepared)
      expect(result.deleted).toBe(0)
      expect(result.summary.conflict).toBe(1)
      expect(removeFileNative).not.toHaveBeenCalled()
      expect(disk.get(USART)).toBe('user edited usart')
      const m = parseManifest(disk.get(MANIFEST_PATH)!)
      expect(m!.files.find((f) => f.path === USART)?.sha256).toBe(await hashContent('usart v1'))
    }
  })

  it('类别级 update 策略也不得自动删除过期手改文件', async () => {
    const { disk, target, prepared } = await obsoleteSetup()
    const result = await target.write(prepared, { groupDefaults: { generated: 'overwrite' } })
    expect(result.deleted).toBe(0)
    expect(disk.get(USART)).toBe('user edited usart')
  })

  it('显式 resolutions[path]=overwrite 才删除，清单随之移除条目', async () => {
    const { disk, target, prepared } = await obsoleteSetup()
    const result = await target.write(prepared, { resolutions: { [USART]: 'overwrite' } })
    expect(result.deleted).toBe(1)
    expect(removeFileNative).toHaveBeenCalledWith('/proj', USART)
    expect(disk.has(USART)).toBe(false)
    const m = parseManifest(disk.get(MANIFEST_PATH)!)
    expect(m!.files.find((f) => f.path === USART)).toBeUndefined()
  })

  it('未手改的过期文件（磁盘 == 基线）仍正常删除', async () => {
    const manifest = await manifestOf([{ path: USART, group: 'generated', data: 'usart v1' }])
    const disk = stubDesktopDisk({ [USART]: 'usart v1', [MANIFEST_PATH]: serializeManifest(manifest) })
    const target = await pickExportFolder()
    const result = await target!.write(preparedOf([PINS]))
    expect(result.deleted).toBe(1)
    expect(disk.has(USART)).toBe(false)
  })
})

describe('报告 1/2：不信任清单，保护用户入口与备份', () => {
  it('伪造 generated 组的 main.rs / .bak / Cargo.toml 不会被删除', async () => {
    const manifest = await manifestOf([
      { path: 'src/main.rs', group: 'generated', data: 'user main' },
      { path: 'src/generated/pins.rs.bak', group: 'generated', data: 'backup' },
      { path: 'Cargo.toml', group: 'generated', data: '[package]' },
    ])
    const disk = stubDesktopDisk({
      'src/main.rs': 'user main',
      'src/generated/pins.rs.bak': 'backup',
      'Cargo.toml': '[package]',
      [MANIFEST_PATH]: serializeManifest(manifest),
    })
    const target = await pickExportFolder()
    const result = await target!.write(preparedOf([PINS]))
    expect(result.deleted).toBe(0)
    expect(removeFileNative).not.toHaveBeenCalled()
    expect(disk.get('src/main.rs')).toBe('user main')
    expect(disk.get('src/generated/pins.rs.bak')).toBe('backup')
    expect(disk.get('Cargo.toml')).toBe('[package]')
  })

  it('planFolderExecution 防御：伪造 delete 条目指向用户入口/备份一律跳过', async () => {
    const prepared = preparedOf([PINS])
    const execution = await planFolderExecution(
      prepared,
      [
        { path: 'src/main.rs', group: 'generated', action: 'delete' },
        { path: 'src/generated/pins.rs.bak', group: 'generated', action: 'delete' },
        { path: MANIFEST_PATH, group: 'generated', action: 'delete' },
      ],
      { 'src/main.rs': 'user main', 'src/generated/pins.rs.bak': 'backup' },
      null,
      undefined,
    )
    expect(execution.deletes).toEqual([])
  })
})

describe('报告 1：删除失败直接中止，清单不更新', () => {
  it('桌面删除失败 → 抛错，零写入，清单保持原样', async () => {
    const gone = 'src/generated/gone.rs'
    const manifest = await manifestOf([{ path: gone, group: 'generated', data: 'gone v1' }])
    const original = serializeManifest(manifest)
    const disk = stubDesktopDisk({ [gone]: 'gone v1', [MANIFEST_PATH]: original })
    vi.mocked(removeFileNative).mockRejectedValue(new Error('permission denied'))
    const target = await pickExportFolder()
    await expect(target!.write(preparedOf([PINS]))).rejects.toThrow(/删除.*gone\.rs.*失败/)
    expect(writeFolderNative).not.toHaveBeenCalled()
    expect(disk.get(MANIFEST_PATH)).toBe(original)
    expect(disk.get(gone)).toBe('gone v1')
  })

  it('工程文件写入失败 → 清单不得提前更新', async () => {
    stubDesktopDisk({})
    vi.mocked(writeFolderNative).mockRejectedValueOnce(new Error('disk full'))
    const target = await pickExportFolder()
    await expect(target!.write(preparedOf([PINS]))).rejects.toThrow('disk full')
    expect(writeFolderNative).toHaveBeenCalledTimes(1)
  })

  it('浏览器删除失败（非 NotFound）同样中止，清单原样', async () => {
    vi.mocked(isDesktopApp).mockReturnValue(false)
    const gone = 'src/generated/gone.rs'
    const manifest = await manifestOf([{ path: gone, group: 'generated', data: 'gone v1' }])
    const original = serializeManifest(manifest)
    const data = stubBrowserDisk(
      { [gone]: 'gone v1', [MANIFEST_PATH]: original },
      { failRemove: true },
    )
    const target = await pickExportFolder()
    await expect(target!.write(preparedOf([PINS]))).rejects.toThrow(/删除/)
    expect(data.get(gone)).toBe('gone v1')
    expect(data.get(MANIFEST_PATH)).toBe(original)
  })
})

describe('已有 .bak 永不被静默覆盖', () => {
  it('备份目标已存在 → 跳过本次写入，旧备份与源文件都保留', async () => {
    const disk = stubDesktopDisk({ 'cube.json': 'user cube', 'cube.json.bak': 'old backup' })
    const target = await pickExportFolder()
    const result = await target!.write(preparedOf([CUBE]), { resolutions: { 'cube.json': 'backup' } })
    expect(disk.get('cube.json')).toBe('user cube')
    expect(disk.get('cube.json.bak')).toBe('old backup')
    expect(result.written).toBe(0)
    expect(result.actualWrites).toEqual([])
    expect(writeFolderNative).toHaveBeenCalledTimes(1) // 仅清单
  })
})

describe('actualWrites / actualDeletes 随结果返回', () => {
  it('返回实际写入（含备份、不含清单）与删除路径', async () => {
    const gone = 'src/generated/gone.rs'
    const manifest = await manifestOf([
      { path: gone, group: 'generated', data: 'gone v1' },
      { path: 'src/generated/pins.rs', group: 'generated', data: 'pins v1' },
    ])
    stubDesktopDisk({
      [gone]: 'gone v1',
      'src/generated/pins.rs': 'pins v1',
      'cube.json': 'user cube',
      [MANIFEST_PATH]: serializeManifest(manifest),
    })
    const target = await pickExportFolder()
    const result = await target!.write(
      preparedOf([PINS, { path: 'src/generated/clock.rs', group: 'generated', content: 'clock' }, CUBE]),
      { resolutions: { 'cube.json': 'backup' } },
    )
    expect(result.actualDeletes).toEqual([gone])
    expect(result.actualWrites).toEqual([
      'cube.json.bak',
      'src/generated/pins.rs',
      'src/generated/clock.rs',
      'cube.json',
    ])
    expect(result.actualWrites).not.toContain(MANIFEST_PATH)
  })
})

describe('桌面 createNew 标记：新建（含备份）标记，已有不标记', () => {
  it('update 不标记；create/新备份标记 createNew:true', async () => {
    const manifest = await manifestOf([{ path: 'src/generated/pins.rs', group: 'generated', data: 'pins v1' }])
    stubDesktopDisk({
      'src/generated/pins.rs': 'pins v1',
      'cube.json': 'user cube',
      [MANIFEST_PATH]: serializeManifest(manifest),
    })
    const target = await pickExportFolder()
    const prepared = preparedOf([
      PINS,
      { path: 'src/generated/clock.rs', group: 'generated', content: 'clock' },
      CUBE,
    ])
    await target!.write(prepared, { resolutions: { 'cube.json': 'backup' } })
    const files = vi.mocked(writeFolderNative).mock.calls.flatMap((c) => c[1]) as {
      path: string
      createNew?: boolean
    }[]
    const byPath = new Map(files.map((f) => [f.path, f]))
    expect(byPath.get('src/generated/clock.rs')?.createNew).toBe(true)
    expect(byPath.get('cube.json.bak')?.createNew).toBe(true)
    expect(byPath.get(MANIFEST_PATH)?.createNew).toBeUndefined()
    expect(byPath.get('src/generated/pins.rs')?.createNew).toBeUndefined()
    expect(byPath.get('cube.json')?.createNew).toBeUndefined()
  })
})

describe('isCurrent 会话复核', () => {
  it('首次写盘前失效 → 中止，零写入零删除，清单不更新', async () => {
    const disk = stubDesktopDisk({})
    const target = await pickExportFolder()
    await expect(
      target!.write(preparedOf([PINS]), { isCurrent: () => false }),
    ).rejects.toThrow(ExportBlockedError)
    expect(writeFolderNative).not.toHaveBeenCalled()
    expect(removeFileNative).not.toHaveBeenCalled()
    expect(disk.has(MANIFEST_PATH)).toBe(false)
  })
})

describe('prepareExport 深拷贝 config', () => {
  it('修改 prepared.config 不影响原配置', async () => {
    const prepared = await prepareExport(
      CONFIG,
      getDeviceData(CONFIG.chip),
      { ...DEFAULT_SELECTION, vendorHal: false },
      true,
    )
    expect(prepared.config).toEqual(CONFIG)
    expect(prepared.config).not.toBe(CONFIG)
    prepared.config.projectName = 'mutated'
    prepared.config.features.embassy = true
    expect(CONFIG.projectName).toBe('m21-safety')
    expect(CONFIG.features.embassy).toBe(false)
  })
})

describe('includeMain=false 保留 H417 xtask 构建工具', () => {
  const h417 = EXPORT_BASELINE_CASES.find((c) => c.id === 'ch32h417-dual')!

  it('只过滤双核用户入口，xtask 完整保留', async () => {
    const prepared = await prepareExport(
      h417.config,
      getDeviceData(h417.chip),
      { ...DEFAULT_SELECTION, vendorHal: false },
      false,
    )
    const paths = prepared.files.map((f) => f.path)
    expect(paths).not.toContain('v3f/src/main.rs')
    expect(paths).not.toContain('v5f/src/main.rs')
    expect(paths).toContain('xtask/src/main.rs')
    expect(paths).toContain('xtask/Cargo.toml')
  })

  it('includeMain=true 时用户入口仍在', async () => {
    const prepared = await prepareExport(
      h417.config,
      getDeviceData(h417.chip),
      { ...DEFAULT_SELECTION, vendorHal: false },
      true,
    )
    const paths = prepared.files.map((f) => f.path)
    expect(paths).toContain('v3f/src/main.rs')
    expect(paths).toContain('v5f/src/main.rs')
  })
})
