// M1 基座锁定测试：文件组分类 + 导出清单（纯模型层，无 IO）。
import { describe, it, expect } from 'vitest'
import { classifyFileGroup, withFileGroups } from '@/model/codegen/fileGroup'
import {
  MANIFEST_PATH,
  hashContent,
  configHash,
  buildManifest,
  serializeManifest,
  parseManifest,
} from '@/model/codegen/manifest'
import type { ProjectConfig } from '@/model/types'

const cfg: ProjectConfig = {
  version: 1,
  chip: 'CH32V003F4P6',
  projectName: 'demo',
  pins: [],
  naming: { prefix: '' },
  features: { embassy: false, debugPrint: true },
  hal: { rev: 'a0863eb' },
}

describe('classifyFileGroup（按路径归组）', () => {
  it('vendor 前缀 → pack', () => {
    expect(classifyFileGroup('vendor/ch32-hal/src/lib.rs')).toBe('pack')
    expect(classifyFileGroup('vendor/ch32-hal/Cargo.toml')).toBe('pack')
  })
  it('main.rs（单核/双核）→ user_code', () => {
    expect(classifyFileGroup('src/main.rs')).toBe('user_code')
    expect(classifyFileGroup('v3f/src/main.rs')).toBe('user_code')
    expect(classifyFileGroup('core1/src/main.rs')).toBe('user_code')
  })
  it('src/generated → generated', () => {
    expect(classifyFileGroup('src/generated/pins.rs')).toBe('generated')
    expect(classifyFileGroup('v5f/src/generated/mod.rs')).toBe('generated')
  })
  it('骨架/配置/构建文件 → project_file', () => {
    for (const p of [
      'Cargo.toml',
      '.cargo/config.toml',
      'rust-toolchain.toml',
      'build.rs',
      '.gitignore',
      'README.md',
      'cube.json',
      'riscv32ec-unknown-none-elf.json',
      'xtask/src/main.rs', // xtask 是生成的构建工具，归 project_file（非用户代码）
      'memory.x',
      'link.x',
      'v3f/Cargo.toml',
    ]) {
      expect(classifyFileGroup(p)).toBe('project_file')
    }
  })
  it('反斜杠路径归一化', () => {
    expect(classifyFileGroup('src\\generated\\pins.rs')).toBe('generated')
    expect(classifyFileGroup('vendor\\ch32-hal\\lib.rs')).toBe('pack')
  })
  it('withFileGroups 补齐缺省 group、保留已有 group', () => {
    const files = [
      { path: 'src/generated/pins.rs', content: 'x' },
      { path: 'Cargo.toml', content: 'y', group: 'project_file' as const },
      { path: 'src/main.rs', content: 'z' },
    ]
    const out = withFileGroups(files)
    expect(out[0].group).toBe('generated')
    expect(out[1].group).toBe('project_file')
    expect(out[2].group).toBe('user_code')
  })
})

describe('导出清单（manifest）', () => {
  it('MANIFEST_PATH 固定', () => {
    expect(MANIFEST_PATH).toBe('.ch32cube/export-manifest.json')
  })
  it('hashContent 稳定且区分内容', async () => {
    const a = await hashContent('hello')
    const b = await hashContent('hello')
    const c = await hashContent('world')
    expect(a).toBe(b)
    expect(a).not.toBe(c)
    expect(a).toMatch(/^[0-9a-f]{64}$/)
  })
  it('hashContent 文本与等价字节一致', async () => {
    const t = await hashContent('abc')
    const u = await hashContent(new TextEncoder().encode('abc'))
    expect(t).toBe(u)
  })
  it('configHash 对同一配置稳定', async () => {
    expect(await configHash(cfg)).toBe(await configHash({ ...cfg }))
  })
  it('buildManifest 组装 + 排序 + 往返', async () => {
    const entries = [
      { path: 'src/generated/pins.rs', group: 'generated' as const, data: 'pins' },
      { path: 'Cargo.toml', group: 'project_file' as const, data: 'cargo' },
      { path: 'vendor/ch32-hal/lib.rs', group: 'pack' as const, data: new Uint8Array([1, 2, 3]) },
    ]
    const m = await buildManifest(entries, cfg, { name: 'ch32-rs-CubeMX', version: '0.1.0' })
    expect(m.version).toBe(1)
    expect(m.generator.name).toBe('ch32-rs-CubeMX')
    expect(m.files.map((f) => f.path)).toEqual([
      'Cargo.toml',
      'src/generated/pins.rs',
      'vendor/ch32-hal/lib.rs',
    ])
    expect(m.configHash).toMatch(/^[0-9a-f]{64}$/)
    const round = parseManifest(serializeManifest(m))
    expect(round).toEqual(m)
  })
  it('parseManifest 对损坏/版本不符返回 null', () => {
    expect(parseManifest('not json')).toBeNull()
    expect(parseManifest(JSON.stringify({ version: 2, files: [] }))).toBeNull()
    expect(parseManifest(JSON.stringify({ version: 1 }))).toBeNull()
  })
})

describe('parseManifest 不信任清单加固（M21.1）', () => {
  const valid = { path: 'src/generated/pins.rs', group: 'generated', sha256: 'a'.repeat(64) }
  const base = {
    version: 1,
    generator: { name: 'g', version: '1' },
    timestamp: '2026-12-16T00:00:00.000Z',
    configHash: 'c',
    files: [valid],
  }

  it('丢弃非法条目：路径穿越 / 绝对路径 / 盘符 / 非法组 / 非法哈希 / 空路径', () => {
    const m = parseManifest(JSON.stringify({
      ...base,
      files: [
        valid,
        { ...valid, path: '../evil.rs' },
        { ...valid, path: '/abs.rs' },
        { ...valid, path: 'C:/evil.rs' },
        { ...valid, path: 'a/../b.rs' },
        { ...valid, path: '' },
        { ...valid, group: 'root' },
        { ...valid, sha256: 'xyz' },
        { ...valid, sha256: 42 },
        { path: 'src/generated/ok.rs', group: 'generated' }, // 缺 sha256
      ],
    }))
    expect(m?.files).toEqual([valid])
  })

  it('重复路径只保留第一条', () => {
    const m = parseManifest(JSON.stringify({
      ...base,
      files: [valid, { ...valid, sha256: 'b'.repeat(64) }],
    }))
    expect(m?.files).toEqual([valid])
  })

  it('反斜杠路径归一化为正斜杠', () => {
    const m = parseManifest(JSON.stringify({
      ...base,
      files: [{ ...valid, path: 'src\\generated\\pins.rs' }],
    }))
    expect(m?.files[0].path).toBe('src/generated/pins.rs')
  })

  it('缺 generator / timestamp / configHash → 视为损坏返回 null', () => {
    for (const key of ['generator', 'timestamp', 'configHash'] as const) {
      const broken: Record<string, unknown> = { ...base }
      delete broken[key]
      expect(parseManifest(JSON.stringify(broken))).toBeNull()
    }
  })
})
