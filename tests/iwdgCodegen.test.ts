import { describe, expect, it } from 'vitest'
import { buildManifest, classifyFileGroup, generateProject } from '@/model/codegen'
import { checkConflicts } from '@/model/conflicts'
import { getDeviceData } from '@/model/device'
import { derivePeripheralUsage } from '@/model/peripherals'
import { findPeripheralDescriptor } from '@/model/peripherals/descriptor'
import { preflight } from '@/model/preflight'
import type { GeneratedFile, ProjectConfig } from '@/model/types'
import { buildExportPlan } from '@/services/exportPlan'
import { parseProjectFile } from '@/services/projectFile'
import { EXPORT_BASELINE_CASES } from './fixtures/m20/exportBaselineCases'

const base = EXPORT_BASELINE_CASES.find(({ id }) => id === 'ch32v203-embassy')!.config
const data = getDeviceData(base.chip)
const modulePath = 'src/generated/iwdg.rs'
const userPath = 'src/main.rs'

function withWatchdog(timeoutUs?: number | string | boolean, enabled = true): ProjectConfig {
  return {
    ...base,
    peripherals: {
      ...base.peripherals,
      IWDG: { enabled, params: timeoutUs === undefined ? {} : { timeoutUs } },
    },
  }
}

function planEntries(files: GeneratedFile[]) {
  return files.map(({ path, content }) => ({ path, group: classifyFileGroup(path), data: content }))
}

describe('CH32V203 片内独立看门狗', () => {
  it('从器件描述取名义超时，只有显式启用才分配片内实例', () => {
    expect(findPeripheralDescriptor(data.peripherals, 'IWDG')).toMatchObject({
      pinModel: 'none',
      clockSource: 'LSI',
      params: { timeoutUs: { default: 1_000_000, min: 100, max: 26_214_400 } },
    })
    for (const chip of ['CH32V003F4P6', 'CH582M']) {
      expect(findPeripheralDescriptor(getDeviceData(chip).peripherals, 'IWDG')).toBeNull()
    }
    const usageOf = (config: ProjectConfig) => derivePeripheralUsage(config, data).find(({ id }) => id === 'IWDG')
    expect(usageOf(base)).toMatchObject({ enabled: false, pins: [], remap: null })
    expect(usageOf(withWatchdog())).toMatchObject({
      enabled: true, pins: [], remap: null, params: { timeoutUs: 1_000_000 },
    })
  })

  it('IWDG 根据工程启停生成，独立于可勾选的外设和时钟模块', () => {
    const selection = { usart: false, spi: false, i2c: false, adc: false, clock: false }
    const { errors, files } = generateProject(withWatchdog(), data, selection)
    expect(errors).toEqual([])
    expect(files.map(({ path }) => path)).toContain(modulePath)
    expect(files.map(({ path }) => path)).not.toContain('src/generated/clock.rs')
    expect(generateProject(withWatchdog(undefined, false), data, selection).files.map(({ path }) => path))
      .not.toContain(modulePath)
  })

  it.each(['iwgd', 'toString'])('拒绝激活未注册的驱动 %s', (driver) => {
    const invalidData = {
      ...data,
      peripherals: {
        ...data.peripherals,
        onChip: data.peripherals.onChip?.map((instance) =>
          instance.id === 'IWDG' ? { ...instance, driver } : instance),
      },
    }
    const config = withWatchdog()
    const error = expect.objectContaining({
      code: 'PERIPHERAL_DRIVER_UNSUPPORTED',
      level: 'error',
      peripheral: 'IWDG',
    })
    expect(checkConflicts(config, invalidData)).toContainEqual(error)
    expect(generateProject(config, invalidData)).toEqual({ files: [], errors: [error] })
    expect(preflight(config, invalidData).errors).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_DRIVER_UNSUPPORTED',
      target: { view: 'peripherals', peripheral: 'IWDG' },
    }))
  })

  it.each([100, 1_000_000, 26_214_400])('在混合 Embassy 工程中生成 %s µs，只配置看门狗', (timeoutUs) => {
    const config = withWatchdog(timeoutUs)
    const { files, errors } = generateProject(config, data, { readme: false })
    expect(errors).toEqual([])
    const source = files.find(({ path }) => path === modulePath)?.content
    const timeout = source?.match(/IndependentWatchdog::new\([^,]+, ([\d_]+)\)/)?.[1]
    expect(Number(timeout?.replaceAll('_', ''))).toBe(timeoutUs)
    const aggregate = files.find(({ path }) => path === 'src/generated/mod.rs')!.content
    expect(aggregate).toContain('pub mod iwdg;')
    expect(aggregate).toContain('pub iwdg:')
    expect(aggregate.match(/p\.IWDG\b/g)).toHaveLength(1)
    const rust = files.filter(({ path }) => path.endsWith('.rs'))
      .flatMap(({ content }) => content.split('\n'))
      .filter((line) => !line.trimStart().startsWith('//'))
      .join('\n')
    expect(rust)
      .not.toMatch(/\.(?:unleash|pet)\s*\(/)
  })

  it.each([0, 99, 100.5, 26_214_401, '1000', true, Number.NaN, Infinity])('非法参数 %s 在工作区和导出均报同一字段错误', (timeoutUs) => {
    const config = withWatchdog(timeoutUs)
    const diagnostics = checkConflicts(config, data)
    const error = diagnostics.find(({ peripheral, parameter }) => peripheral === 'IWDG' && parameter === 'timeoutUs')
    expect(error).toMatchObject({ code: 'PERIPHERAL_PARAM_INVALID', level: 'error' })
    const result = generateProject(config, data)
    expect(result.files).toEqual([])
    expect(result.errors).toContainEqual(error)
    expect(preflight(config, data).errors).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_PARAM_INVALID',
      target: { view: 'peripherals', peripheral: 'IWDG' },
    }))
  })

  it('导入的 null 超时会报错，缺少参数时用器件默认值', () => {
    const config = withWatchdog()
    const parsed = parseProjectFile(JSON.stringify({
      ...config,
      peripherals: { ...config.peripherals, IWDG: { enabled: true, params: { timeoutUs: null } } },
    }))
    expect(parsed).toEqual({ error: expect.stringContaining('peripherals.IWDG.params.timeoutUs') })
    expect(generateProject(config, data).errors).toEqual([])
  })

  it('保存往返后停用，重新导出移除生成文件并保护用户入口', async () => {
    const config = withWatchdog(123_456)
    const first = generateProject(config, data, { readme: false })
    expect(first.errors).toEqual([])
    const parsed = parseProjectFile(first.files.find(({ path }) => path === 'cube.json')!.content)
    if ('error' in parsed) throw new Error(parsed.error)
    expect(parsed.config.peripherals?.IWDG).toEqual({ enabled: true, params: { timeoutUs: 123_456 } })

    const disabled = {
      ...parsed.config,
      peripherals: { ...parsed.config.peripherals, IWDG: { enabled: false, params: { timeoutUs: 99 } } },
    }
    const next = generateProject(disabled, data, { readme: false })
    expect(next.errors).toEqual([])
    const reopened = parseProjectFile(next.files.find(f => f.path === 'cube.json')!.content)
    if ('error' in reopened) throw new Error(reopened.error)
    reopened.config.peripherals!.IWDG.enabled = true
    expect(preflight(reopened.config, data).errors).toContainEqual(expect.objectContaining({
      code: 'PERIPHERAL_PARAM_INVALID', message: expect.stringContaining('peripherals.IWDG.params.timeoutUs'),
    }))
    expect(next.files.some(({ path }) => path === modulePath)).toBe(false)

    const manifest = await buildManifest(planEntries(first.files), config, { name: 'cubemx', version: '0.1.0' })
    const disk = Object.fromEntries(first.files.map(({ path, content }) => [path, content]))
    disk[userPath] += '\n// application watchdog lifecycle\n'
    const plan = await buildExportPlan(planEntries(next.files), manifest, disk)
    expect(plan).toContainEqual({ path: modulePath, group: 'generated', action: 'delete' })
    expect(plan).toContainEqual({ path: userPath, group: 'user_code', action: 'conflict', resolution: 'skip' })
  })
})
