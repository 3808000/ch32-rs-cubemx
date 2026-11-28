// M8 类别级冲突策略（对齐 CubeMX2 Automatic Conflict Handling Rules）测试：
// resolveGroupDefaults 三档映射、buildExportPlan 的 groupDefaults 生效、
// planFolderExecution 的「逐文件决议 > 策略默认 > 组默认」优先级与 user_code 硬保护、
// projectFile 对 conflictPolicy 的宽容校验（非法丢弃 / 合法保留 / 旧工程缺省）。
import { describe, expect, it } from 'vitest'
import type {
  ConflictPolicy,
  ExportPlanEntry,
  FileGroup,
  ProjectConfig,
} from '@/model/types'
import { MANIFEST_PATH } from '@/model/codegen'
import {
  buildExportPlan,
  resolveGroupDefaults,
  type DiskSnapshot,
  type ExportPlanInputEntry,
} from '@/services/exportPlan'
import { parseProjectFile, serializeProjectFile } from '@/services/projectFile'
import { planFolderExecution, type ConflictResolutions, type PreparedExport } from '@/services/projectExport'

/** 解析成功时取 config；失败直接抛错（与 projectFile.test.ts 一致）。 */
function expectConfig(text: string): ProjectConfig {
  const result = parseProjectFile(text)
  if ('error' in result) throw new Error(`期望解析成功，实际失败：${result.error}`)
  return result.config
}

function entry(path: string, group: FileGroup, data: string): ExportPlanInputEntry {
  return { path, group, data }
}

/** 构造最小 PreparedExport（planFolderExecution 只读 files/vendorEntries/config）。 */
function preparedOf(files: { path: string; group: FileGroup; content: string }[], config: ProjectConfig): PreparedExport {
  return {
    files: files.map((f) => ({ path: f.path, group: f.group, content: f.content })),
    vendorEntries: [],
    snapshot: {},
    config,
  }
}

const CONFIG: ProjectConfig = {
  version: 1,
  chip: 'CH32V003F4P6',
  projectName: 'policy-demo',
  pins: [],
  naming: { prefix: '' },
  features: { embassy: false, debugPrint: true },
  hal: { rev: 'a0863eb' },
}

function conflictPlan(path: string, group: FileGroup): ExportPlanEntry[] {
  return [{ path, group, action: 'conflict', resolution: 'skip' }]
}

describe('resolveGroupDefaults 三档映射', () => {
  it('缺省策略（undefined）→ 空表，不含 user_code', () => {
    const defaults = resolveGroupDefaults()
    expect(defaults).toEqual({})
    expect(defaults.user_code).toBeUndefined()
  })

  it('safe → 空表（conflict 回退 skip = M1 安全网现状）', () => {
    expect(resolveGroupDefaults({ mode: 'safe' })).toEqual({})
  })

  it('update → generated/project_file/pack 均 overwrite，且不含 user_code', () => {
    const defaults = resolveGroupDefaults({ mode: 'update' })
    expect(defaults).toEqual({
      generated: 'overwrite',
      project_file: 'overwrite',
      pack: 'overwrite',
    })
    expect(defaults.user_code).toBeUndefined()
    expect(Object.keys(defaults)).not.toContain('user_code')
  })

  it('custom 只含显式指定的组（缺省组回退 safe，不出现在表里）', () => {
    const defaults = resolveGroupDefaults({
      mode: 'custom',
      groups: { generated: 'backup' },
    })
    expect(defaults).toEqual({ generated: 'backup' })
    expect(defaults.project_file).toBeUndefined()
    expect(defaults.pack).toBeUndefined()
  })

  it('custom 忽略 groups 里的 user_code（硬保护不参与策略）', () => {
    const defaults = resolveGroupDefaults({
      mode: 'custom',
      groups: { generated: 'skip', user_code: 'overwrite' },
    })
    expect(defaults).toEqual({ generated: 'skip' })
    expect(defaults.user_code).toBeUndefined()
  })

  it('custom 的 base-merge：project_file 保留，generated/pack 降级为 overwrite', () => {
    const defaults = resolveGroupDefaults({
      mode: 'custom',
      groups: { generated: 'base-merge', project_file: 'base-merge', pack: 'base-merge' },
    })
    expect(defaults).toEqual({
      generated: 'overwrite',
      project_file: 'base-merge',
      pack: 'overwrite',
    })
  })

  it('custom 的 skip/backup 原样保留', () => {
    const defaults = resolveGroupDefaults({
      mode: 'custom',
      groups: { generated: 'skip', project_file: 'skip', pack: 'backup' },
    })
    expect(defaults).toEqual({ generated: 'skip', project_file: 'skip', pack: 'backup' })
  })
})

describe('buildExportPlan 的 groupDefaults 生效', () => {
  it('不传 groupDefaults → conflict 默认 resolution=skip（回归）', async () => {
    const plan = await buildExportPlan(
      [entry('src/generated/pins.rs', 'generated', 'generated v2')],
      null,
      { 'src/generated/pins.rs': 'user edited' },
    )
    expect(plan).toEqual([
      { path: 'src/generated/pins.rs', group: 'generated', action: 'conflict', resolution: 'skip' },
    ])
  })

  it('groupDefaults.generated=overwrite → conflict 条目默认覆盖', async () => {
    const plan = await buildExportPlan(
      [entry('src/generated/pins.rs', 'generated', 'generated v2')],
      null,
      { 'src/generated/pins.rs': 'user edited' },
      { generated: 'overwrite' },
    )
    expect(plan[0].resolution).toBe('overwrite')
  })

  it('groupDefaults 只作用于对应组：pack 默认不影响 generated 冲突', async () => {
    const plan = await buildExportPlan(
      [entry('src/generated/pins.rs', 'generated', 'generated v2')],
      null,
      { 'src/generated/pins.rs': 'user edited' },
      { pack: 'overwrite', project_file: 'backup' },
    )
    expect(plan[0].resolution).toBe('skip')
  })

  it('create/update/unchanged 条目不因 groupDefaults 改变（无 resolution 字段）', async () => {
    const disk = { 'src/generated/new.rs': 'same' }
    const plan = await buildExportPlan(
      [
        entry('src/generated/brand-new.rs', 'generated', 'new'),
        entry('src/generated/new.rs', 'generated', 'same'),
      ],
      null,
      disk,
      { generated: 'overwrite' },
    )
    expect(plan.map((e) => e.action)).toEqual(['create', 'unchanged'])
    for (const item of plan) expect(item.resolution).toBeUndefined()
  })

  it('空表 groupDefaults 与不传完全等价', async () => {
    const input = [entry('src/generated/pins.rs', 'generated', 'generated v2')]
    const disk = { 'src/generated/pins.rs': 'user edited' }
    const withoutArg = await buildExportPlan(input, null, disk)
    const withEmpty = await buildExportPlan(input, null, disk, {})
    expect(withEmpty).toEqual(withoutArg)
  })
})

describe('planFolderExecution：逐文件决议 > 策略默认 > 组默认', () => {
  it('逐文件 resolutions 优先于 groupDefaults（generated conflict 选 skip 不写盘）', async () => {
    const prepared = preparedOf(
      [{ path: 'src/generated/pins.rs', group: 'generated', content: 'generated v2' }],
      CONFIG,
    )
    const execution = await planFolderExecution(
      prepared,
      conflictPlan('src/generated/pins.rs', 'generated'),
      { 'src/generated/pins.rs': 'user edited' },
      null,
      { 'src/generated/pins.rs': 'skip' },
      { generated: 'overwrite' },
    )
    expect(execution.written).toBe(0)
    expect(execution.skipped).toBe(1)
    expect(execution.writes.map((w) => w.path)).toEqual([MANIFEST_PATH])
  })

  it('update 档下 generated conflict 默认覆盖（无逐文件决议）', async () => {
    const prepared = preparedOf(
      [{ path: 'src/generated/pins.rs', group: 'generated', content: 'generated v2' }],
      CONFIG,
    )
    const execution = await planFolderExecution(
      prepared,
      conflictPlan('src/generated/pins.rs', 'generated'),
      { 'src/generated/pins.rs': 'user edited' },
      null,
      undefined,
      { generated: 'overwrite' },
    )
    expect(execution.written).toBe(1)
    expect(execution.writes.find((w) => w.path === 'src/generated/pins.rs')?.data).toBe('generated v2')
  })

  it('user_code 硬保护：即使显式 resolutions/groupDefaults 要求覆盖也 skip', async () => {
    const prepared = preparedOf([{ path: 'src/main.rs', group: 'user_code', content: 'generated main' }], CONFIG)
    const execution = await planFolderExecution(
      prepared,
      conflictPlan('src/main.rs', 'user_code'),
      { 'src/main.rs': 'user main' },
      null,
      { 'src/main.rs': 'overwrite' },
      { user_code: 'overwrite' },
    )
    expect(execution.written).toBe(0)
    expect(execution.skipped).toBe(1)
    expect(execution.writes.map((w) => w.path)).toEqual([MANIFEST_PATH])
  })

  it('切换 BLE 时阻止损坏现有入口，迁移后同步 cube.json 与生成区', async () => {
    const oldConfig = { ...CONFIG, features: { ...CONFIG.features, ble: true } }
    const prepared = preparedOf([{ path: 'cube.json', group: 'project_file', content: JSON.stringify(CONFIG) }], CONFIG)
    const plan: ExportPlanEntry[] = [
      { path: 'cube.json', group: 'project_file', action: 'update' },
      { path: 'src/generated/ble.rs', group: 'generated', action: 'delete' },
    ]
    const disk = {
      'src/main.rs': 'fn main() -> ! { generated::ble::start() }',
      'src/generated/ble.rs': 'old code',
      'Cargo.toml': '[dependencies]\nwchble = { path = "vendor/wchble" }',
      'cube.json': JSON.stringify(oldConfig),
    }
    await expect(planFolderExecution(prepared, plan, disk, null, undefined))
      .rejects.toThrow('src/main.rs 需要迁移后才能停用 BLE')
    const migrated = { ...disk, 'src/main.rs': 'fn main() { generated::init(p); }' }
    const execution = await planFolderExecution(prepared, plan, migrated, null, undefined)
    expect(execution.deletes).toEqual(['src/generated/ble.rs'])
    expect(execution.writes.map((write) => write.path)).toEqual(['cube.json', MANIFEST_PATH])
    expect(execution.writes[0].data).toBe(JSON.stringify(CONFIG))
    await expect(planFolderExecution(
      preparedOf([], oldConfig),
      [],
      { 'src/main.rs': migrated['src/main.rs'] },
      null,
      undefined,
    )).rejects.toThrow('src/main.rs 需要迁移后才能启用 BLE')
  })

  it('旧 shim 入口需先显式迁移，之后才能重新导出或停用 BLE', async () => {
    const legacy = {
      'src/main.rs': 'fn main() -> ! { generated::ble::run() }',
      'src/generated/ble.rs': '旧 shim 生成内容',
      'Cargo.toml': '[dependencies]\nch5xx-ble = { path = "vendor/ch5xx-ble" }',
    }
    const enabled = { ...CONFIG, features: { ...CONFIG.features, ble: true } }

    await expect(planFolderExecution(preparedOf([], enabled), [], legacy, null, undefined))
      .rejects.toThrow('src/main.rs 需要迁移后才能启用 BLE')
    await expect(planFolderExecution(preparedOf([], CONFIG), [], legacy, null, undefined))
      .rejects.toThrow('src/main.rs 需要迁移后才能停用 BLE')
  })

  it('不传 groupDefaults 时 Cargo.toml conflict 仍默认标记区合并（M1 等价）', async () => {
    const prepared = preparedOf([{ path: 'Cargo.toml', group: 'project_file', content: '[package]\nnew = 1' }], CONFIG)
    const execution = await planFolderExecution(
      prepared,
      conflictPlan('Cargo.toml', 'project_file'),
      { 'Cargo.toml': '[package]\nold = 1' },
      null,
      undefined,
      undefined,
    )
    // 无标记区时 mergeCargoToml 保守返回原文件 → 跳过
    expect(execution.written).toBe(0)
    expect(execution.skipped).toBe(1)
  })

  it('update 档下 Cargo.toml conflict 默认覆盖（策略优先于标记区合并）', async () => {
    const prepared = preparedOf([{ path: 'Cargo.toml', group: 'project_file', content: '[package]\nnew = 1' }], CONFIG)
    const execution = await planFolderExecution(
      prepared,
      conflictPlan('Cargo.toml', 'project_file'),
      { 'Cargo.toml': '[package]\nold = 1' },
      null,
      undefined,
      { project_file: 'overwrite' },
    )
    expect(execution.written).toBe(1)
    expect(execution.writes.find((w) => w.path === 'Cargo.toml')?.data).toBe('[package]\nnew = 1')
  })
})

describe('旧 BLE 栈 Cargo 拦截（计划后的有效内容）', () => {
  const GEN_CARGO =
    '# >>> ch32-cubemx generated >>>\n[dependencies]\nwchble = { path = "vendor/wchble" }\n# <<< ch32-cubemx generated <<<\n'

  function cargoPrepared(content: string): PreparedExport {
    return preparedOf([{ path: 'Cargo.toml', group: 'project_file', content }], CONFIG)
  }

  /** 统一走 plan：磁盘 Cargo 与生成内容冲突，默认标记区合并（无标记区时保守跳过）。 */
  function cargoExecution(
    diskCargo: string,
    resolutions?: ConflictResolutions,
    groupDefaults?: Parameters<typeof planFolderExecution>[5],
    extraDisk?: DiskSnapshot,
  ) {
    return planFolderExecution(
      cargoPrepared(GEN_CARGO),
      conflictPlan('Cargo.toml', 'project_file'),
      { 'Cargo.toml': diskCargo, ...extraDisk },
      null,
      resolutions,
      groupDefaults,
    )
  }

  it('无标记区时 merge 保守跳过，磁盘残留 ch5xx-ble → 阻止', async () => {
    await expect(cargoExecution('[dependencies]\nch5xx-ble = { path = "vendor/ch5xx-ble" }\n'))
      .rejects.toThrow('已取消的旧 BLE 栈')
  })

  it('本轮显式覆盖（逐文件决议或类别级 update 档）→ 旧依赖被生成内容替换，放行', async () => {
    const legacy = '[dependencies]\nch5xx-ble = { path = "vendor/ch5xx-ble" }\n'
    const byFile = await cargoExecution(legacy, { 'Cargo.toml': 'overwrite' })
    expect(byFile.writes.find((w) => w.path === 'Cargo.toml')?.data).toBe(GEN_CARGO)
    const byGroup = await cargoExecution(legacy, undefined, { project_file: 'overwrite' })
    expect(byGroup.written).toBe(1)
  })

  it('旧依赖在标记区内 → 正确合并移除后放行，区外用户内容保留', async () => {
    const diskCargo =
      '# >>> ch32-cubemx generated >>>\n[dependencies]\nch5xx-ble = { path = "vendor/ch5xx-ble" }\n# <<< ch32-cubemx generated <<<\n[profile.dev]\nopt-level = 1\n'
    const execution = await cargoExecution(diskCargo)
    const written = execution.writes.find((w) => w.path === 'Cargo.toml')?.data as string
    expect(written).toContain('wchble')
    expect(written).not.toContain('ch5xx-ble')
    expect(written).toContain('[profile.dev]\nopt-level = 1')
  })

  it('旧依赖在标记区外（用户手写区）→ 合并保留 → 阻止，不自动删除', async () => {
    const diskCargo =
      '# >>> ch32-cubemx generated >>>\n[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", features = ["embassy"] }\n# <<< ch32-cubemx generated <<<\n[dependencies.ch5xx-ble]\npath = "vendor/ch5xx-ble"\n'
    await expect(cargoExecution(diskCargo)).rejects.toThrow('ch5xx-ble 依赖')
  })

  it('官方 ch58x-hal "ble" feature 残留（跨行 inline table，入口已干净）→ 阻止', async () => {
    const diskCargo =
      '[dependencies]\nch58x-hal = {\n  path = "vendor/ch58x-hal",\n  features = ["embassy", "ble"],\n}\n'
    await expect(planFolderExecution(
      cargoPrepared(GEN_CARGO),
      conflictPlan('Cargo.toml', 'project_file'),
      { 'Cargo.toml': diskCargo, 'src/main.rs': 'fn main() {}' },
      null,
      undefined,
    )).rejects.toThrow('ch58x-hal 的 "ble" feature')
  })

  it('段形式 [dependencies.ch58x-hal] 与 package 别名（含 target 依赖表）→ 阻止', async () => {
    const cases = [
      '[dependencies.ch58x-hal]\npath = "vendor/ch58x-hal"\nfeatures = ["embassy", "ble"]\n\n[profile.release]\nlto = true\n',
      '[dependencies]\nradio = { package = "ch58x-hal", path = "vendor/ch58x-hal", features = ["ble"] }\n',
      '[dependencies.radio]\npackage = "ch58x-hal"\npath = "vendor/ch58x-hal"\nfeatures = ["ble"]\n',
      "[target.'cfg(unix)'.dependencies]\nradio = { package = 'ch58x-hal', features = ['ble'] }\n",
      '[dependencies]\nshim = { package = "ch5xx-ble", path = "vendor/ch5xx-ble" }\n',
    ]
    for (const diskCargo of cases) {
      await expect(cargoExecution(diskCargo)).rejects.toThrow('已取消的旧 BLE 栈')
    }
  })

  it('[features] 的 "<dep>/ble" 转发（含别名与 ?/ 形式）实际启用官方栈 → 阻止', async () => {
    const cases = [
      '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", features = ["embassy"] }\n[features]\ndefault = ["ch58x-hal/ble"]\n',
      '[features]\ndefault = ["radio/ble"]\n[dependencies]\nradio = { package = "ch58x-hal", path = "vendor/ch58x-hal" }\n',
      '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", optional = true }\n[features]\nble = ["ch58x-hal?/ble"]\n',
    ]
    for (const diskCargo of cases) {
      await expect(cargoExecution(diskCargo)).rejects.toThrow('feature 转发')
    }
  })

  it('官方 git 源未声明 default-features=false → 上游默认含 ble，阻止；声明后放行', async () => {
    const git = 'https://github.com/ch32-rs/ch58x-hal.git'
    const cases = [
      `[dependencies]\nch58x-hal = { git = "${git}", rev = "611954e" }\n`,
      // 显式 features 不含 ble 也不免除默认：cargo 的 features 与 default 叠加
      `[dependencies]\nch58x-hal = { git = "${git}", features = ["embassy"] }\n`,
      `[dependencies]\nradio = { package = "ch58x-hal", git = "${git}" }\n`,
    ]
    for (const diskCargo of cases) {
      await expect(cargoExecution(diskCargo)).rejects.toThrow('官方 git 源')
    }
    const execution = await cargoExecution(
      `[dependencies]\nch58x-hal = { git = "${git}", rev = "611954e", default-features = false, features = ["embassy"] }\n`,
    )
    expect(execution.written).toBe(0)
  })

  it('path 依赖按磁盘实际包内 default 判定：旧 vendor 拦截，净化 vendor／缺包不误判', async () => {
    const oldVendor: DiskSnapshot = {
      'vendor/ch58x-hal/Cargo.toml':
        '[package]\nname = "ch58x-hal"\nversion = "0.1.0"\n\n[features]\ndefault = ["ble", "embassy"]\nembassy = ["dep:embassy-sync"]\nble = []\n',
    }
    const sanitizedVendor: DiskSnapshot = {
      'vendor/ch58x-hal/Cargo.toml':
        '[package]\nname = "ch58x-hal"\nversion = "0.1.0"\n\n[features]\ndefault = ["embassy"]\nembassy = ["dep:embassy-sync"]\n',
    }
    const pathDep = '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", features = ["embassy"] }\n'
    // 旧 vendor 默认含 ble 且未关默认 → 阻止
    await expect(cargoExecution(pathDep, undefined, undefined, oldVendor)).rejects.toThrow('旧 vendor 包')
    // 显式 default-features=false → 即使旧 vendor 也放行
    const disabled = await cargoExecution(
      '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", default-features = false, features = ["embassy"] }\n',
      undefined,
      undefined,
      oldVendor,
    )
    expect(disabled.written).toBe(0)
    // 已净化 vendor（default 不含 ble）→ 不误判
    const sanitized = await cargoExecution(pathDep, undefined, undefined, sanitizedVendor)
    expect(sanitized.written).toBe(0)
    // 包内 Cargo 读不到 → 保守放行（边界：无法实证默认）
    const missing = await cargoExecution(pathDep)
    expect(missing.written).toBe(0)
  })

  it('本次未生成 Cargo.toml 但磁盘残留旧依赖 → 仍阻止', async () => {
    await expect(planFolderExecution(
      preparedOf([], CONFIG),
      [],
      { 'Cargo.toml': '[dependencies]\nch5xx-ble = { path = "vendor/ch5xx-ble" }\n' },
      null,
      undefined,
    )).rejects.toThrow('已取消的旧 BLE 栈')
  })

  it('不误报：[features] 同名普通 feature、数组注释里的 "ble"、无 ble 的 legacy 档、wchble 新内容', async () => {
    const cases = [
      // [features] 下名为 ch5xx-ble 的普通 feature 不是依赖
      '[features]\nch5xx-ble = []\ndefault = ["ch5xx-ble"]\n[dependencies]\nserde = "1"\n',
      // 多行 features 数组内的注释提到 "ble" 不算启用
      '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", features = [\n  "embassy", # "ble"\n] }\n',
      // legacy 普通档与子串 feature 名
      '[dependencies]\nch58x-hal = { path = "vendor/ch58x-hal", features = ["embassy", "ble-extra"] }\n',
      // 注释行与行尾注释提及旧栈
      '[dependencies]\n# ch5xx-ble = { path = "vendor/ch5xx-ble" }\nserde = "1" # ble\n',
      // wchble + Trouble 新导出内容
      '[dependencies]\nwchble = { path = "vendor/wchble" }\ntrouble-host = { path = "vendor/trouble-host", features = ["peripheral", "gatt"] }\n',
      // 未声明为 ch58x-hal 的同名转发不命中
      '[features]\ndefault = ["radio/ble"]\n[dependencies]\nradio = { package = "some-other-hal", version = "1" }\n',
    ]
    for (const diskCargo of cases) {
      const execution = await cargoExecution(diskCargo)
      // 无标记区 → 保守跳过，不报错
      expect(execution.written).toBe(0)
    }
  })
})

describe('parseProjectFile 的 conflictPolicy 宽容校验', () => {
  it('合法策略原样保留（含合法 groups）', () => {
    const config = expectConfig(
      JSON.stringify({
        version: 1,
        chip: 'CH32V003F4P6',
        conflictPolicy: {
          mode: 'custom',
          groups: { generated: 'overwrite', project_file: 'base-merge', user_code: 'skip' },
        },
      }),
    )
    expect(config.conflictPolicy).toEqual({
      mode: 'custom',
      groups: { generated: 'overwrite', project_file: 'base-merge', user_code: 'skip' },
    })
  })

  it('mode 非法 → 丢弃整个字段（顶层未知字段仍保留）', () => {
    const config = expectConfig(
      JSON.stringify({
        version: 1,
        chip: 'CH32V003F4P6',
        conflictPolicy: { mode: 'aggressive', groups: { generated: 'overwrite' } },
        futureField: 'kept',
      }),
    )
    expect(config).not.toHaveProperty('conflictPolicy')
    expect((config as unknown as Record<string, unknown>).futureField).toBe('kept')
  })

  it('groups 只接受已知 FileGroup key 与已知 resolution value', () => {
    const config = expectConfig(
      JSON.stringify({
        version: 1,
        chip: 'CH32V003F4P6',
        conflictPolicy: {
          mode: 'custom',
          groups: {
            generated: 'overwrite',
            pack: 'nuke', // 非法 value
            mystery_group: 'skip', // 非法 key
            project_file: 'base-merge',
            42: 'skip', // 非法 key 类型
          },
        },
      }),
    )
    expect(config.conflictPolicy).toEqual({
      mode: 'custom',
      groups: { generated: 'overwrite', project_file: 'base-merge' },
    })
  })

  it('groups 全部非法时保留 mode、省略 groups', () => {
    const config = expectConfig(
      JSON.stringify({
        version: 1,
        chip: 'CH32V003F4P6',
        conflictPolicy: { mode: 'update', groups: { pack: 'bogus' } },
      }),
    )
    expect(config.conflictPolicy).toEqual({ mode: 'update' })
  })

  it('conflictPolicy 非对象 → 丢弃字段', () => {
    const config = expectConfig(
      JSON.stringify({ version: 1, chip: 'CH32V003F4P6', conflictPolicy: 'update' }),
    )
    expect(config).not.toHaveProperty('conflictPolicy')
  })

  it('旧工程无 conflictPolicy → 属性不存在（缺省 safe）', () => {
    const config = expectConfig(JSON.stringify({ version: 1, chip: 'CH32V003F4P6' }))
    expect(config).not.toHaveProperty('conflictPolicy')
  })

  it('合法策略经 serialize/parse 往返一致', () => {
    const config = expectConfig(
      JSON.stringify({
        version: 1,
        chip: 'CH32V003F4P6',
        conflictPolicy: { mode: 'update' },
      }),
    )
    const roundTrip = expectConfig(serializeProjectFile(config))
    expect(roundTrip.conflictPolicy).toEqual({ mode: 'update' })
  })
})

describe('ConflictPolicy 类型契约（编译期 + 运行期形状）', () => {
  it('safe/update 不带 groups 也是合法策略', () => {
    const policies: ConflictPolicy[] = [{ mode: 'safe' }, { mode: 'update' }]
    for (const p of policies) expect(resolveGroupDefaults(p)).toBeTypeOf('object')
  })
})
