// 工程导出应用服务：封装「生成 → 内嵌 vendor HAL → 打包/落盘」的完整流程。
// 视图层（CodegenDialog）只负责选项与提示，IO 与编排全部在本层完成；
// 桌面端（Tauri）与浏览器按运行环境自动分流（desktop.ts）。
//
// M1 再生成安全网：
// - 目录导出先读取目标目录现状 + `.ch32cube/export-manifest.json`，构建逐文件 plan；
// - 按文件组执行保护策略（generated 重写、project_file 生成一次、Cargo.toml 标记区合并、
//   pack/user_code 已存在不覆盖），conflict 默认跳过；
// - 导出结束写回 manifest（ZIP 与目录导出都写），便于下次跨会话比较。
import JSZip from 'jszip'
import { changedExportPath } from './exportSnapshot'
import {
  BLE_VENDOR_SCRIPT,
  TROUBLE_VENDOR_ZIP,
  WCHBLE_VENDOR_ZIP,
} from '@/model/codegen/ch5xx/bleVendor'
import {
  MANIFEST_PATH,
  buildManifest,
  classifyFileGroup,
  generateProject,
  parseManifest,
  resolveHalBackend,
  serializeManifest,
} from '@/model/codegen'
import type {
  CodegenSelection,
  ConflictResolution,
  DeviceData,
  ExportManifest,
  ExportPlanEntry,
  FileGroup,
  GeneratedFile,
  ProjectConfig,
} from '@/model/types'
import {
  isDesktopApp,
  pickFolderNative,
  readFolderNative,
  removeFileNative,
  saveFileNative,
  writeFolderNative,
} from '@/services/desktop'
import {
  buildExportPlan,
  isDeletableGeneratedPath,
  normalizeRelPath,
  summarizeExportPlan,
  type DiskSnapshot,
  type ExportPlanInputEntry,
  type ExportPlanSummary,
  type GroupDefaults,
} from '@/services/exportPlan'

/** 生成器标识：写入 manifest，便于未来做版本迁移/告警。 */
export const GENERATOR = { name: 'ch32-rs-CubeMX', version: '0.1.0' } as const

export interface PreparedExport {
  /** 生成的工程文件（已按 includeMain 过滤 main.rs） */
  files: GeneratedFile[]
  /** vendor/<halBackend> 内嵌源码（二进制条目；ch32-hal 或 ch5xx-hal） */
  vendorEntries: { path: string; data: Uint8Array }[]
  /** 导出快照（用于 diff 预览） */
  snapshot: Record<string, string>
  /** 生成时使用的配置（manifest 的 configHash 来源） */
  config: ProjectConfig
}

/** zip 对应的 vendor 生成脚本（npm run …），用于加载失败提示。 */
function vendorScriptFor(zipName: string): string {
  if (zipName === 'ch5xx-hal.zip') return 'vendor:hal5xx'
  if (zipName === WCHBLE_VENDOR_ZIP || zipName === TROUBLE_VENDOR_ZIP) return BLE_VENDOR_SCRIPT
  return 'vendor:hal'
}

/** 生成工程内容并解包 vendor HAL 源码（ZIP 与目录导出共用）。 */
export async function prepareExport(
  config: ProjectConfig,
  data: DeviceData,
  selection: CodegenSelection,
  includeMain: boolean,
): Promise<PreparedExport> {
  // 配置含 Vue 响应式对象。按工程 JSON 格式在第一次 await 前固定内容。
  config = JSON.parse(JSON.stringify(config))
  const result = generateProject(config, data, { ...selection })
  if (result.errors.length > 0) {
    throw new ExportBlockedError(result.errors[0].message)
  }
  // 单核为 src/main.rs，双核 workspace 为 <核>/src/main.rs：都算用户区。
  // M21.1：按文件组过滤，xtask/src/main.rs 是构建工具（project_file），不随 includeMain 移除。
  const files = result.files.filter(
    (f) => includeMain || (f.group ?? classifyFileGroup(f.path)) !== 'user_code',
  )
  const snapshot: Record<string, string> = {}
  for (const f of files) snapshot[f.path] = f.content

  const vendorEntries: { path: string; data: Uint8Array }[] = []
  // 实际后端由工程配置和芯片默认值决定。
  const backend = resolveHalBackend(config, data)

  const extractZip = async (zipName: string): Promise<void> => {
    const resp = await fetch(`${import.meta.env.BASE_URL}vendor/${zipName}`)
    if (!resp.ok) {
      throw new Error(
        `HAL 源码包加载失败：${resp.status}（先运行 npm run ${vendorScriptFor(zipName)}）`,
      )
    }
    const zip = await JSZip.loadAsync(await resp.arrayBuffer())
    // zip 内路径已含 <crate>/ 前缀 → 统一写为 vendor/<crate>/...
    for (const e of Object.values(zip.files).filter((x) => !x.dir)) {
      vendorEntries.push({ path: `vendor/${e.name}`, data: await e.async('uint8array') })
    }
  }

  if (selection.vendorHal) {
    // 按 HAL 后端选 zip（ch32-hal / ch5xx-hal）
    await extractZip(backend === 'ch5xx-hal' ? 'ch5xx-hal.zip' : 'ch32-hal.zip')
  }
  // M19 19.4：BLE 工程始终 path 依赖 vendor/wchble 与 vendor/trouble-host（含 host-macros）。
  // 两个 zip 由 npm run vendor:ble 生成，浏览器 ZIP 与 CLI 使用同一份字节。
  if (config.features?.ble ?? false) {
    for (const zip of [WCHBLE_VENDOR_ZIP, TROUBLE_VENDOR_ZIP]) await extractZip(zip)
  }
  return { files, vendorEntries, snapshot, config }
}

/** 错误级冲突导致导出被阻止（调用方据此展示原因，不再继续）。 */
export class ExportBlockedError extends Error {}

// ---------- 浏览器目录读写（File System Access API） ----------
// 最小类型声明：TS 5.6 DOM lib 尚不完整。

interface FsWritableLike {
  write(data: string | Uint8Array): Promise<void>
  close(): Promise<void>
}

interface FsFileHandleLike {
  readonly name: string
  createWritable(): Promise<FsWritableLike>
  getFile(): Promise<File>
}

interface FsDirectoryHandleLike {
  readonly name: string
  getDirectoryHandle(name: string, options?: { create?: boolean }): Promise<FsDirectoryHandleLike>
  getFileHandle(name: string, options?: { create?: boolean }): Promise<FsFileHandleLike>
  removeEntry(name: string, options?: { recursive?: boolean }): Promise<void>
  values(): AsyncIterableIterator<FsFileHandleLike | FsDirectoryHandleLike>
}

type ShowDirectoryPicker = (options?: { mode?: 'read' | 'readwrite' }) => Promise<FsDirectoryHandleLike>

/** 目录写入能力：Chromium 系（安全上下文）或 Tauri 桌面端。 */
export function supportsFolderExport(): boolean {
  const browser = 'showDirectoryPicker' in window && window.isSecureContext
  return browser || isDesktopApp()
}

/** 不支持目录导出时的提示文案（空串 = 支持）。 */
export function folderExportHint(): string {
  if (supportsFolderExport()) return ''
  return 'showDirectoryPicker' in window
    ? '当前页面不是安全上下文（需 HTTPS 或 localhost），请使用 ZIP 导出'
    : '当前浏览器不支持目录写入，请使用 ZIP 导出'
}

/** 按 'a/b/c.rs' 逐级建目录并写入内容（File System Access API）。 */
async function writeFileAt(root: FsDirectoryHandleLike, { path, data, createNew }: FolderWrite): Promise<void> {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) return
  let dir = root
  for (const seg of segments) dir = await dir.getDirectoryHandle(seg, { create: true })
  // 浏览器无独占创建接口。缩短二次读盘与实际创建的间隔，尤其保护入口和备份。
  if (createNew) {
    try {
      await dir.getFileHandle(fileName)
      throw new ExportBlockedError(`${path} 已存在，请重新预览后再导出`)
    } catch (error) {
      if (!isNotFoundError(error)) throw error
    }
  }
  const file = await dir.getFileHandle(fileName, { create: !!createNew })
  const writable = await file.createWritable()
  await writable.write(data)
  await writable.close()
}

/** 目录 IO 错误是否为「不存在」（与 Rust remove_file 的宽容行为对齐）。 */
function isNotFoundError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'NotFoundError'
}

/** 删除 'a/b/c.rs'（仅用于 generated 组清理）；不存在视为成功，其它失败必须抛出。 */
async function removeFileAt(root: FsDirectoryHandleLike, path: string): Promise<void> {
  const segments = path.split('/').filter(Boolean)
  const fileName = segments.pop()
  if (!fileName) return
  let dir = root
  for (const seg of segments) {
    try {
      dir = await dir.getDirectoryHandle(seg)
    } catch (e) {
      if (isNotFoundError(e)) return
      throw e
    }
  }
  try {
    await dir.removeEntry(fileName)
  } catch (e) {
    // 文件已不存在：视为成功；权限等真实失败如实上报（M21.1）
    if (!isNotFoundError(e)) throw e
  }
}

/** 递归读取目录现状；跳过 target/ 与 .git/（与桌面端一致）。 */
async function readBrowserDisk(root: FsDirectoryHandleLike): Promise<DiskSnapshot> {
  const disk: DiskSnapshot = Object.create(null)
  async function walk(dir: FsDirectoryHandleLike, prefix: string): Promise<void> {
    for await (const child of dir.values()) {
      if ('values' in child) {
        if (child.name === 'target' || child.name === '.git') continue
        await walk(child, `${prefix}${child.name}/`)
      } else {
        const file = await child.getFile()
        disk[`${prefix}${child.name}`] = new Uint8Array(await file.arrayBuffer())
      }
    }
  }
  await walk(root, '')
  return disk
}

/** 用户在原生/浏览器目录选择中取消。 */
export function isAbortError(e: unknown): boolean {
  return typeof e === 'object' && e !== null && (e as { name?: string }).name === 'AbortError'
}

// ---------- 目录导出 plan / manifest ----------

/** 目录读取 + plan 构建结果（UI 预览用）。 */
export interface FolderExportInspection {
  plan: ExportPlanEntry[]
  summary: ExportPlanSummary
  /** 目标目录现状，用于写入前与最新内容比对 */
  disk: DiskSnapshot
  /** 目录是否可读；M21.1 起读失败直接中止，成功时恒为 true（字段保留兼容） */
  readable: boolean
  /** 是否读到有效的上次 manifest */
  manifestFound: boolean
  manifest: ExportManifest | null
}

/** 用户对 conflict 文件的逐项决定（path → resolution）。 */
export type ConflictResolutions = Record<string, ConflictResolution>

export interface FolderWriteOptions {
  /** 最后一次异步检查后、首次文件操作前复核当前工程和选项。 */
  isCurrent?: () => boolean
  /** 预览计划和快照只用于判断是否过期，实际操作总是根据新读取的目录计算。 */
  plan?: ExportPlanEntry[]
  disk?: DiskSnapshot
  /** 用户在冲突 UI 中的逐项选择；未列出的 conflict 按 groupDefaults / 组默认处理 */
  resolutions?: ConflictResolutions
  /** 类别级冲突策略默认值（M8）；逐文件 resolutions 优先，未传时与 M1 行为一致 */
  groupDefaults?: GroupDefaults
}

/** 目录导出结果：plan 摘要 + 实际执行计数。 */
export interface FolderExportResult {
  root: string
  readable: boolean
  /** 实际写入的工程文件数（不含 manifest 与 .bak 备份） */
  written: number
  /** 实际删除成功的 generated 文件数 */
  deleted: number
  /** 实际写入的路径（含备份，不含清单），供 UI 展示 */
  actualWrites: string[]
  /** 实际删除的路径，供 UI 展示 */
  actualDeletes: string[]
  /** 按组策略/冲突选择跳过、以及 unchanged 的文件数 */
  skipped: number
  /** 生成 .bak 备份数 */
  backedUp: number
  manifestWritten: boolean
  /** plan 中各动作计数（动作可能因组策略实际不执行，见 written/skipped） */
  summary: ExportPlanSummary
}

/** 目录导出目标：先选择（用户手势内），再 inspect（预览）→ write（确认后落盘）。 */
export interface FolderExportTarget {
  readonly root: string
  /** 读取目录现状并构建 plan，不写盘；groupDefaults 决定 conflict 条目的默认 resolution。 */
  inspect(
    prepared: PreparedExport,
    options?: { groupDefaults?: GroupDefaults },
  ): Promise<FolderExportInspection>
  /** 按 plan 写盘；不传 options 时自行读取目录并构建 plan。 */
  write(prepared: PreparedExport, options?: FolderWriteOptions): Promise<FolderExportResult>
}

/** 把 prepared 展开为带 group 的 plan 输入条目（工程文件 + vendor）。 */
function flatten(prepared: PreparedExport): ExportPlanInputEntry[] {
  return [
    ...prepared.files.map((f) => ({
      path: f.path,
      group: f.group ?? classifyFileGroup(f.path),
      data: f.content as string | Uint8Array,
    })),
    ...prepared.vendorEntries.map((v) => ({
      path: v.path,
      group: 'pack' as FileGroup,
      data: v.data as string | Uint8Array,
    })),
  ]
}

const textDecoder = new TextDecoder()

function decodeText(data: string | Uint8Array): string {
  return typeof data === 'string' ? data : textDecoder.decode(data)
}

function hasOwn(obj: object, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(obj, key)
}

function isCargoToml(path: string): boolean {
  return path.split('/').pop() === 'Cargo.toml'
}

function readManifestFromDisk(disk: DiskSnapshot): ExportManifest | null {
  if (!hasOwn(disk, MANIFEST_PATH)) return null
  return parseManifest(decodeText(disk[MANIFEST_PATH]))
}

/** 现有入口由用户维护。切换 BLE 运行时前，先让入口适配目标配置。 */
function checkBleEntrypoint(prepared: PreparedExport, disk: DiskSnapshot): void {
  const existing = disk['src/main.rs']
  if (existing === undefined) return
  const main = decodeText(existing).replace(/\/\*[\s\S]*?\*\/|\/\/[^\n]*/g, '')
  const usesBle = /\bgenerated\s*::\s*(?:ble\b|\{[^}]*\bble\b)/.test(main)
  const wantsBle = prepared.config.features.ble === true
  const cargo = disk['Cargo.toml']
  const hadWchble = cargo !== undefined && decodeText(cargo).includes('vendor/wchble')
  const hadBle = hadWchble || disk['src/generated/ble.rs'] !== undefined
  if (!wantsBle && (!hadBle || !usesBle)) return
  if (wantsBle && usesBle && /\bble\s*::\s*start\s*\(/.test(main)) return
  if (wantsBle && hadWchble && !/\bgenerated\s*::\s*init\s*\(/.test(main)) return
  const operation = wantsBle ? '启用' : '停用'
  throw new ExportBlockedError(
    `当前目录的 src/main.rs 需要迁移后才能${operation} BLE。请用当前配置导出含入口骨架的 ZIP，` +
    '参考其中的 src/main.rs 调整现有入口并保留应用代码，然后重新生成到此目录。',
  )
}

async function inspectPrepared(
  prepared: PreparedExport,
  disk: DiskSnapshot,
  readable: boolean,
  groupDefaults?: GroupDefaults,
): Promise<FolderExportInspection> {
  checkBleEntrypoint(prepared, disk)
  const manifest = readManifestFromDisk(disk)
  const plan = await buildExportPlan(flatten(prepared), manifest, disk, groupDefaults)
  return {
    plan,
    summary: summarizeExportPlan(plan),
    disk,
    readable,
    manifestFound: manifest !== null,
    manifest,
  }
}

// ---------- Cargo.toml 标记区合并 ----------
// 只替换 `# >>> ch32-cubemx generated >>>` … `# <<<` 区间，保留用户写在标记区外的内容。
// 纯函数由 services/tomlMerge.ts（M1.6）提供，无标记区时保守返回原文件。
import { mergeCargoToml } from '@/services/tomlMerge'

// ---------- plan 执行 ----------

interface FolderWrite {
  path: string
  data: string | Uint8Array
  /** 新建文件（含备份）标记；桌面端据此走仅创建语义，已有文件不标记（M21.1） */
  createNew?: boolean
}

interface FolderPlanExecution {
  deletes: string[]
  backups: FolderWrite[]
  /** 工程文件写入（不含清单；清单由 manifestWrite 最后单独落盘） */
  writes: FolderWrite[]
  manifestWrite: FolderWrite
  written: number
  deleted: number
  skipped: number
  summary: ExportPlanSummary
  manifestWritten: boolean
}

/**
 * 按 plan 计算实际写盘操作与下一份 manifest（纯计算，不做 IO；导出以便单测策略优先级）。
 *
 * 组策略在此层生效（plan 只描述内容差异，不改变 CubeMX 式文件组保护）：
 * - generated：update/overwrite 写入；conflict 默认 skip（用户选择 / M8 类别级策略可覆盖）；
 * - project_file：已存在默认不覆盖（生成一次）；Cargo.toml 走标记区合并；
 * - pack：已存在默认跳过；
 * - user_code：已存在永不覆盖（硬保护，不受类别级策略影响）。
 * M8：conflict 默认 resolution = 逐文件 resolutions > groupDefaults[group] > 组原有默认；
 * 不传 groupDefaults 时行为与 M1 完全一致。
 * M21.1：跳过冲突（任何组）保留生成器最后一次实际写入的基线，无历史则不认领；
 * 过期 generated（obsolete）默认保留手改，仅显式 resolutions[path]=overwrite 才删除。
 */
export async function planFolderExecution(
  prepared: PreparedExport,
  plan: ExportPlanEntry[],
  disk: DiskSnapshot,
  manifest: ExportManifest | null,
  resolutions: ConflictResolutions | undefined,
  groupDefaults?: GroupDefaults,
): Promise<FolderPlanExecution> {
  checkBleEntrypoint(prepared, disk)
  const inputs = flatten(prepared)
  const inputByPath = new Map(inputs.map((e) => [normalizeRelPath(e.path), e]))
  const diskByPath = new Map(Object.entries(disk).map(([p, d]) => [normalizeRelPath(p), d]))
  const manifestByPath = new Map(
    (manifest?.files ?? []).map((e) => [normalizeRelPath(e.path), e]),
  )

  const deletes: string[] = []
  const backups: FolderWrite[] = []
  const writes: FolderWrite[] = []
  const finalData = new Map<string, { group: FileGroup; data: string | Uint8Array }>()
  // conflict 被跳过的文件（任何组）：manifest 保留旧条目（而不是记录磁盘哈希），
  // 这样下次导出仍会再次提示冲突，避免静默覆盖用户改动；无旧条目则不认领。
  const preserveOldEntry = new Set<string>()
  let written = 0
  let skipped = 0

  /** 跳过写盘：conflict（含 obsolete）保留旧基线；非冲突跳过记录磁盘现状（与基线一致）。 */
  const skipEntry = (path: string, group: FileGroup, item: ExportPlanEntry): void => {
    skipped++
    if (item.action === 'conflict') {
      if (manifestByPath.has(path)) preserveOldEntry.add(path)
    } else if (diskByPath.has(path)) {
      finalData.set(path, { group, data: diskByPath.get(path)! })
    }
  }

  for (const item of plan) {
    if (item.action !== 'delete') continue
    const path = normalizeRelPath(item.path)
    // 防御：只允许删除 generated 组，路径须在生成区白名单内（不信任清单），且磁盘仍在
    if (item.group !== 'generated' || !isDeletableGeneratedPath(path) || !diskByPath.has(path)) {
      skipped++
      continue
    }
    deletes.push(path)
  }

  for (const item of plan) {
    if (item.action === 'delete') continue
    const path = normalizeRelPath(item.path)
    // 过期 generated（M21.1）：默认保留用户手改；仅显式逐文件 overwrite 才删除
    if (item.obsolete) {
      if (!diskByPath.has(path)) skipped++ // 文件已不存在：清单自然移除
      else if (resolutions?.[path] === 'overwrite' && isDeletableGeneratedPath(path)) deletes.push(path)
      else skipEntry(path, item.group, item)
      continue
    }
    const input = inputByPath.get(path)
    if (!input) {
      skipped++
      continue
    }
    const exists = diskByPath.has(path)
    const diskData = exists ? diskByPath.get(path)! : undefined
    const explicit = resolutions?.[path]
    const group = input.group

    if (item.action === 'unchanged') {
      skipped++
      if (exists) finalData.set(path, { group, data: diskData! })
      else finalData.set(path, { group, data: input.data })
      continue
    }

    if (item.action === 'create' && exists) {
      throw new ExportBlockedError(`${path} 已存在，请重新预览`)
    }
    if (!exists) {
      writes.push({ path, data: input.data, createNew: true })
      finalData.set(path, { group, data: input.data })
      written++
      continue
    }

    // 以下均为「磁盘已有该文件，且本次内容不同」（update / conflict）
    let mode: ConflictResolution
    if (group === 'user_code') {
      // 用户区永不覆盖（即使 plan 判为 update/conflict；类别级策略不适用于硬保护）
      mode = 'skip'
    } else if (item.action === 'conflict') {
      // M8 类别级策略：逐文件选择 > 策略默认 > 组原有默认。
      // 组原有默认：generated 取 plan 决议（缺省 skip）；Cargo.toml 走标记区合并；其它 skip。
      const fallback =
        group === 'generated'
          ? (item.resolution ?? 'skip')
          : group === 'project_file' && isCargoToml(path)
            ? 'base-merge'
            : 'skip'
      mode = explicit ?? groupDefaults?.[group] ?? fallback
    } else if (group === 'pack') {
      // vendor：已存在默认保留本地内容（update 动作不受类别级策略影响）
      mode = explicit ?? 'skip'
    } else if (group === 'project_file') {
      // 清单证明配置回读文件未被手改，可以同步这一轮的配置。
      if (path === 'cube.json' || (path === '.cargo/config.toml' && prepared.config.features.ble)) {
        mode = explicit ?? 'overwrite'
      } else {
        mode = explicit ?? (isCargoToml(path) ? 'base-merge' : 'skip')
      }
    } else {
      // generated：update 默认可安全覆盖（manifest 证明用户没改过）
      mode = explicit ?? 'overwrite'
    }

    if (mode === 'skip') {
      skipEntry(path, group, item)
      continue
    }

    let dataToWrite: string | Uint8Array = input.data
    if (mode === 'base-merge' && isCargoToml(path)) {
      const existingText = decodeText(diskData!)
      const generatedText = decodeText(input.data)
      const merged = mergeCargoToml(existingText, generatedText)
      if (merged === existingText) {
        // 合并无变化等同跳过：conflict 时同样保留旧基线，不认领用户内容
        skipEntry(path, group, item)
        continue
      }
      dataToWrite = merged
    }
    // 非 Cargo 文件的 base-merge 没有标记区可合并：按覆盖处理（UI 有说明）
    if (mode === 'backup') {
      const bakPath = `${path}.bak`
      // 已有备份永不被静默覆盖：无法安全备份时跳过本次写入
      if (diskByPath.has(bakPath)) {
        skipEntry(path, group, item)
        continue
      }
      backups.push({ path: bakPath, data: diskData!, createNew: true })
    }

    writes.push({ path, data: dataToWrite })
    finalData.set(path, { group, data: dataToWrite })
    written++
  }

  // ---------- 下一份 manifest ----------
  const manifestInputs: ExportPlanInputEntry[] = []
  for (const [path, value] of finalData) {
    if (preserveOldEntry.has(path)) continue
    manifestInputs.push({ path, group: value.group, data: value.data })
  }
  // 上次 manifest 中本次未生成、但仍保留在磁盘上的非 generated 文件（例如用户本地 vendor）
  for (const oldEntry of manifest?.files ?? []) {
    const path = normalizeRelPath(oldEntry.path)
    if (path === MANIFEST_PATH || finalData.has(path) || inputByPath.has(path)) continue
    if (oldEntry.group === 'generated') continue
    if (!diskByPath.has(path)) continue
    preserveOldEntry.add(path)
  }

  const nextManifest = await buildManifest(manifestInputs, prepared.config, GENERATOR)
  for (const path of preserveOldEntry) {
    const oldEntry = manifestByPath.get(path)
    if (oldEntry) {
      nextManifest.files.push({ path, group: oldEntry.group, sha256: oldEntry.sha256 })
    }
  }
  nextManifest.files.sort((a, b) => a.path.localeCompare(b.path))
  // 清单最后单独写入（M21.1）：工程文件全部落盘后才更新，失败时不得提前认领
  const manifestWrite: FolderWrite = {
    path: MANIFEST_PATH,
    data: serializeManifest(nextManifest),
    ...(diskByPath.has(MANIFEST_PATH) ? {} : { createNew: true }),
  }

  return {
    deletes,
    backups,
    writes,
    manifestWrite,
    written,
    deleted: deletes.length,
    skipped,
    summary: summarizeExportPlan(plan),
    manifestWritten: true,
  }
}

/** 目录 IO 抽象：读现状 / 删单文件 / 批量写（桌面与浏览器各自实现）。 */
interface FolderIo {
  read(): Promise<DiskSnapshot>
  /** 删除单个文件；不存在视为成功，其它失败必须抛出（由上层如实报告）。 */
  remove(path: string): Promise<void>
  write(files: FolderWrite[]): Promise<void>
}

function createFolderTarget(root: string, io: FolderIo): FolderExportTarget {
  async function readDisk(): Promise<DiskSnapshot> {
    try {
      return await io.read()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      throw new ExportBlockedError(`目标目录读取失败，已中止目录导出以保护已有文件（${message}）。请改用 ZIP 导出。`)
    }
  }
  return {
    root,
    inspect: async (prepared, options) =>
      inspectPrepared(prepared, await readDisk(), true, options?.groupDefaults),
    write: async (prepared, options) => {
      const disk = await readDisk()
      const manifest = readManifestFromDisk(disk)
      const plan = await buildExportPlan(flatten(prepared), manifest, disk, options?.groupDefaults)
      if (options?.disk) {
        const changed = changedExportPath(options.disk, disk, options.plan ?? [], plan)
        if (changed) throw new ExportBlockedError(`${changed} 已变化，请重新预览后再导出`)
      }
      const execution = await planFolderExecution(
        prepared,
        plan,
        disk,
        manifest,
        options?.resolutions,
        options?.groupDefaults,
      )
      if (options?.isCurrent && !options.isCurrent()) throw new ExportBlockedError('预览已失效，请重新生成')
      // 任一删除失败直接中止，清单不更新
      for (const path of execution.deletes) {
        try {
          await io.remove(path)
        } catch (e) {
          const msg = e instanceof Error ? e.message : String(e)
          throw new Error(`删除 ${path} 失败，已中止导出（清单未更新）：${msg}`)
        }
      }
      await io.write([...execution.backups, ...execution.writes])
      // 清单最后更新
      await io.write([execution.manifestWrite])
      return {
        root,
        readable: true,
        written: execution.written,
        deleted: execution.deletes.length,
        skipped: execution.skipped,
        backedUp: execution.backups.length,
        manifestWritten: execution.manifestWritten,
        summary: execution.summary,
        actualWrites: [...execution.backups, ...execution.writes].map((f) => f.path),
        actualDeletes: execution.deletes,
      }
    },
  }
}

// ---------- 导出入口 ----------

/** ZIP 导出结果。 */
export interface ZipExportResult {
  /** 工程文件数（不含 vendor 与 manifest） */
  written: number
  manifestWritten: boolean
}

/** ZIP 导出：返回导出摘要；用户在保存对话框中取消返回 null。manifest 一并打包。 */
export async function exportAsZip(
  prepared: PreparedExport,
  projectName: string,
): Promise<ZipExportResult | null> {
  const zip = new JSZip()
  const folder = zip.folder(projectName)!
  for (const f of prepared.files) folder.file(f.path, f.content)
  for (const v of prepared.vendorEntries) folder.file(v.path, v.data)
  const manifest = await buildManifest(
    flatten(prepared).map((e) => ({ path: e.path, group: e.group, data: e.data })),
    prepared.config,
    GENERATOR,
  )
  folder.file(MANIFEST_PATH, serializeManifest(manifest))
  const blob = await zip.generateAsync({ type: 'blob' })
  if (isDesktopApp()) {
    // WebKitGTK 不处理 <a download>：走原生保存对话框
    const bytes = new Uint8Array(await blob.arrayBuffer())
    const saved = await saveFileNative(`${projectName}.zip`, bytes, [
      { name: 'ZIP 压缩包', extensions: ['zip'] },
    ])
    if (!saved) return null
  } else {
    const url = URL.createObjectURL(blob)
    const el = document.createElement('a')
    el.href = url
    el.download = `${projectName}.zip`
    el.click()
    URL.revokeObjectURL(url)
  }
  return { written: prepared.files.length + prepared.vendorEntries.length, manifestWritten: true }
}

/** 选择导出目录（必须在用户点击手势内调用）：桌面端原生对话框 / 浏览器目录选择。
 *  用户取消返回 null；拿到 target 后先 inspect() 预览、确认后再 write()。 */
export async function pickExportFolder(): Promise<FolderExportTarget | null> {
  if (isDesktopApp()) {
    const dir = await pickFolderNative('选择工程导出目录')
    if (!dir) return null
    return createFolderTarget(dir, {
      read: async () => {
        const files = await readFolderNative(dir)
        const disk: DiskSnapshot = Object.create(null)
        for (const f of files) disk[f.path] = f.data
        return disk
      },
      remove: (path) => removeFileNative(dir, path),
      write: async (files) => {
        if (files.length === 0) return
        // createNew 仅标记新建文件（含备份）；已有文件不标记（桌面端据此走仅创建语义）
        await writeFolderNative(
          dir,
          files.map((f) => ({ path: f.path, data: f.data, ...(f.createNew ? { createNew: true } : {}) })),
        )
      },
    })
  }

  const picker = (window as unknown as { showDirectoryPicker?: ShowDirectoryPicker }).showDirectoryPicker
  if (!picker) throw new Error('当前浏览器不支持目录写入')
  const dir = await picker.call(window, { mode: 'readwrite' })
  return createFolderTarget(dir.name, {
    read: () => readBrowserDisk(dir),
    remove: (path) => removeFileAt(dir, path),
    write: async (files) => {
      for (const f of files) await writeFileAt(dir, f)
    },
  })
}
