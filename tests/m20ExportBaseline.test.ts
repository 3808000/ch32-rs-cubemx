// M20.0 导出基线（2026-12-01，基线提交 e5238bb）。
// 目的：把「七颗芯片当前已能生成的工程」逐文件钉在 sha256 上，任何生成器/数据/模板改动只要
// 改变生成物就会在这里失败。基线只存哈希与元数据（体积小、diff 可读），完整内容由生成器复现。
//
// 基线不是「通过证书」：它证明同一输入产出同一字节，不证明生成物能编译；真实 Rust 构建由
// CI 的 rust-build 作业（verify:build 代表组合）负责，见 docs/M20_EXPORT_BASELINE.md。
//
// 有意变更生成物时：
//   M20_UPDATE_BASELINE=1 npx vitest run tests/m20ExportBaseline.test.ts
// 然后逐条复核基线 JSON 的 diff 并写入 docs/M20_EXPORT_BASELINE.md 的变更记录。
import fs from 'node:fs'
import { beforeAll, afterAll, describe, expect, it, vi } from 'vitest'
import { generateProject, hashContent } from '@/model/codegen'
import { HAL_REV } from '@/model/codegen/halRev'
import { CH5XX_HAL_REV } from '@/model/codegen/ch5xx/halRev'
import { getDeviceData } from '@/model/device'
import type { ProjectConfig } from '@/model/types'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

const BASELINE_PATH = new URL('./fixtures/m20/export-baseline.json', import.meta.url)
const UPDATE = process.env.M20_UPDATE_BASELINE === '1'

// README 内嵌真实生成时间；固定系统时间，保证哈希只看内容不看运行时刻。
const FIXED_NOW = new Date('2026-01-01T00:00:00.000Z')
beforeAll(() => {
  vi.useFakeTimers({ now: FIXED_NOW, toFake: ['Date'] })
})
afterAll(() => {
  vi.useRealTimers()
})

interface BaselineCase {
  chip: string
  runtime: string
  files: Record<string, string>
}

interface Baseline {
  baseline: string
  halRev: string
  ch5xxHalRev: string
  cases: Record<string, BaselineCase>
}

function readBaseline(): Baseline {
  return JSON.parse(fs.readFileSync(BASELINE_PATH, 'utf8')) as Baseline
}

/** 路径排序用码元比较（不用 localeCompare）：避免 ICU/区域设置不同导致 CI 与本机键序不一致。 */
function byPath(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/** 生成 → { path: sha256 }（路径码元排序，保证 JSON diff 稳定且跨环境一致）。 */
async function hashFiles(config: ProjectConfig): Promise<Record<string, string>> {
  const data = getDeviceData(config.chip)
  const result = generateProject(config, data)
  expect(result.errors.map((e) => `${e.code}: ${e.message}`)).toEqual([])
  const out: Record<string, string> = {}
  for (const file of [...result.files].sort((a, b) => byPath(a.path, b.path))) {
    out[file.path] = await hashContent(file.content)
  }
  return out
}

/** 每个用例必须出现的代表产物：防止基线在「生成文件悄悄变少」时仍然通过。 */
const REQUIRED_PATHS: Record<string, string[]> = {
  'ch32v003-blocking': [
    'Cargo.toml',
    'rust-toolchain.toml',
    '.cargo/config.toml',
    'riscv32ec-unknown-none-elf.json',
    'cube.json',
    'src/generated/clock.rs',
    'src/generated/pins.rs',
    'src/generated/exti.rs',
    'src/generated/usart.rs',
    'src/generated/adc.rs',
  ],
  'ch32v103-blocking': [
    'Cargo.toml',
    'cube.json',
    'src/generated/clock.rs',
    'src/generated/usart.rs',
    'src/generated/spi.rs',
    'src/generated/i2c.rs',
    'src/generated/adc.rs',
  ],
  'ch32v203-embassy': [
    'Cargo.toml',
    'src/main.rs',
    'src/generated/usart.rs',
    'src/generated/spi.rs',
    'src/generated/i2c.rs',
    'src/generated/adc.rs',
  ],
  'ch32v307-blocking': ['Cargo.toml', 'riscv32imfc-unknown-none-elf.json', 'src/generated/clock.rs'],
  'ch32x035-blocking': ['Cargo.toml', 'src/generated/clock.rs', 'src/generated/spi.rs'],
  'ch32h417-dual': [
    'Cargo.toml',
    'v3f/Cargo.toml',
    'v5f/Cargo.toml',
    'v3f/src/main.rs',
    'v5f/src/main.rs',
    'xtask/Cargo.toml',
    'xtask/src/main.rs',
    'v3f/src/generated/usart.rs',
    'v5f/src/generated/clock.rs',
  ],
  'ch582m-ble': [
    'Cargo.toml',
    'Cargo.lock',
    '.cargo/config.toml',
    'src/main.rs',
    'src/generated/ble.rs',
    'src/generated/board.rs',
    'src/generated/diag.rs',
    'src/generated/entropy.rs',
  ],
}

describe('M20.0 导出基线：元数据', () => {
  it('用例 id 唯一，且基线覆盖同一组用例', () => {
    const ids = EXPORT_BASELINE_CASES.map((c) => c.id)
    expect(new Set(ids).size).toBe(ids.length)
    if (UPDATE) return
    const cases = readBaseline().cases
    expect(Object.keys(cases)).toEqual(ids)
    for (const testCase of EXPORT_BASELINE_CASES) {
      expect(cases[testCase.id].chip).toBe(testCase.chip)
      expect(cases[testCase.id].runtime).toBe(testCase.runtime)
    }
  })

  it('锁定的 HAL 版本与基线一致（升级 HAL 必须重建基线并复核生成物）', () => {
    if (UPDATE) return
    const baseline = readBaseline()
    expect(baseline.halRev, 'ch32-hal rev 变了：升级后重跑基线并在 docs 记录').toBe(HAL_REV)
    expect(baseline.ch5xxHalRev, 'ch5xx-hal rev 变了：升级后重跑基线并在 docs 记录').toBe(CH5XX_HAL_REV)
  })
})

describe('M20.0 导出基线：逐文件哈希', () => {
  for (const testCase of EXPORT_BASELINE_CASES) {
    it(`${testCase.id} — ${testCase.note}`, async () => {
      const hashes = await hashFiles(testCase.config)
      const baseline = UPDATE ? null : readBaseline().cases[testCase.id]

      // 代表产物必须在场（先于哈希比对，缺失时给出能力退化而非哈希漂移的信号）
      for (const path of REQUIRED_PATHS[testCase.id] ?? []) {
        expect(hashes, `${testCase.id} 缺少代表产物`).toHaveProperty([path])
      }

      if (baseline) {
        expect(Object.keys(hashes), `${testCase.id} 文件清单变化`).toEqual(Object.keys(baseline.files))
        for (const [path, sha] of Object.entries(baseline.files)) {
          expect(hashes[path], `${testCase.id} / ${path} 内容偏离基线`).toBe(sha)
        }
      }
    })
  }

  it('同一配置连续生成两次哈希一致（确定性）', async () => {
    for (const testCase of EXPORT_BASELINE_CASES) {
      expect(await hashFiles(testCase.config), `${testCase.id} 非确定性生成`).toEqual(
        await hashFiles(testCase.config),
      )
    }
  })

  it('cube.json 回读后重生成，文件哈希不变（工程可重现）', async () => {
    for (const testCase of EXPORT_BASELINE_CASES) {
      const expected = await hashFiles(testCase.config)
      const data = getDeviceData(testCase.config.chip)
      const cube = generateProject(testCase.config, data).files.find((f) => f.path === 'cube.json')
      expect(cube, `${testCase.id} 未生成 cube.json`).toBeDefined()
      const restored = JSON.parse(cube!.content) as ProjectConfig
      expect(await hashFiles(restored), `${testCase.id} 回读 cube.json 后生成物变化`).toEqual(expected)
    }
  })
})

// 更新模式：只写基线 JSON，不落任何工程文件。放在最后，避免影响上面的断言。
if (UPDATE) {
  describe('M20.0 导出基线：写入', () => {
    it('重建基线 JSON', async () => {
      const cases: Record<string, BaselineCase> = {}
      for (const testCase of EXPORT_BASELINE_CASES) {
        cases[testCase.id] = {
          chip: testCase.chip,
          runtime: testCase.runtime,
          files: await hashFiles(testCase.config),
        }
      }
      const baseline: Baseline = {
        baseline: 'M20.0 导出基线（基线提交 e5238bb）',
        halRev: HAL_REV,
        ch5xxHalRev: CH5XX_HAL_REV,
        cases,
      }
      fs.writeFileSync(BASELINE_PATH, JSON.stringify(baseline, null, 2) + '\n')
      // 重建后立即用同一份文件自检，防止写坏。
      expect(readBaseline().cases).toEqual(cases)
    })
  })
}