// 导出服务后端分流：ch58x-hal SDK 全面退役后只剩 ch32-hal / ch5xx-hal。
// 退役旧值由 resolveHalBackend 归一为芯片默认后端；未知后端由 generateProject 诚实阻止；
// vendor zip 与后端一致（浏览器 ZIP 与 CLI 同源）。
import { afterEach, describe, expect, it, vi } from 'vitest'
import JSZip from 'jszip'
import { getDeviceData } from '@/model/device'
import { mergeClockConfig } from '@/model/clock'
import { DEFAULT_SELECTION } from '@/model/types'
import type { ProjectConfig } from '@/model/types'
import { prepareExport } from '@/services/projectExport'

const ch582 = getDeviceData('CH582M')
const v003 = getDeviceData('CH32V003F4P6')

function ch582Config(over: Partial<ProjectConfig> = {}): ProjectConfig {
  return {
    version: 1,
    chip: 'CH582M',
    halBackend: 'ch5xx-hal',
    projectName: 'export-demo',
    pins: [],
    naming: { prefix: '' },
    clock: mergeClockConfig(ch582.clock, {
      source: 'PLL',
      pllSource: 'HSE',
      pll: { div: 8 },
      ahb: 1,
      apb1: 1,
      apb2: 1,
    }),
    features: { embassy: false, debugPrint: false },
    hal: { rev: 'x' },
    ...over,
  }
}

function v003Config(): ProjectConfig {
  return {
    version: 1,
    chip: 'CH32V003F4P6',
    projectName: 'export-demo',
    pins: [],
    naming: { prefix: '' },
    features: { embassy: false, debugPrint: true },
    hal: { rev: 'a0863eb' },
  }
}

/** 用 JSZip 现造一个最小 vendor 包并 stub fetch（不触网）。 */
async function stubVendorZip(crate: string) {
  const zip = new JSZip()
  zip.file(`${crate}/Cargo.toml`, `[package]\nname = "${crate}"\n`)
  const bytes = await zip.generateAsync({ type: 'arraybuffer' })
  const fetchMock = vi.fn(async (_url: string) => ({ ok: true, arrayBuffer: async () => bytes }))
  vi.stubGlobal('fetch', fetchMock)
  return fetchMock
}

afterEach(() => vi.unstubAllGlobals())

describe('prepareExport：退役后端归一，未知后端诚实阻止', () => {
  it('历史 cube.json 缺 halBackend → 归一为 ch5xx-hal，内嵌 ch5xx-hal.zip', async () => {
    const fetchMock = await stubVendorZip('ch5xx-hal')
    const prepared = await prepareExport(ch582Config({ halBackend: undefined }), ch582, DEFAULT_SELECTION, true)
    expect(fetchMock.mock.calls[0][0]).toContain('vendor/ch5xx-hal.zip')
    expect(prepared.files.length).toBeGreaterThan(0)
  })

  it('显式 halBackend=ch5xx-hal → 内嵌 ch5xx-hal.zip', async () => {
    const fetchMock = await stubVendorZip('ch5xx-hal')
    await prepareExport(ch582Config({ halBackend: 'ch5xx-hal' }), ch582, DEFAULT_SELECTION, true)
    expect(fetchMock.mock.calls[0][0]).toContain('vendor/ch5xx-hal.zip')
  })

  it('未知后端抛错，并在消息中带出后端名', async () => {
    await expect(prepareExport(ch582Config({ halBackend: 'other-hal' }), ch582, DEFAULT_SELECTION, true))
      .rejects.toThrow(/other-hal/)
  })
})

describe('prepareExport：vendor zip 与后端一致', () => {
  it('vendorHal=false：ch32-hal 正常生成且不 fetch；ch5xx-hal 受 vendor-only 守卫阻止', async () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)
    const sel = { ...DEFAULT_SELECTION, vendorHal: false }
    const ch32 = await prepareExport(v003Config(), v003, sel, true)
    expect(ch32.files.length).toBeGreaterThan(0)
    expect(ch32.vendorEntries).toEqual([])
    expect(fetchMock).not.toHaveBeenCalled()
    await expect(prepareExport(ch582Config(), ch582, sel, true)).rejects.toThrow('仅支持 vendor 模式')
  })

  it('ch5xx-hal → ch5xx-hal.zip，解包为 vendor/ch5xx-hal/...', async () => {
    const fetchMock = await stubVendorZip('ch5xx-hal')
    const prepared = await prepareExport(ch582Config(), ch582, { ...DEFAULT_SELECTION, vendorHal: true }, true)
    expect(fetchMock.mock.calls[0][0]).toContain('vendor/ch5xx-hal.zip')
    expect(prepared.vendorEntries.map((v) => v.path)).toEqual(['vendor/ch5xx-hal/Cargo.toml'])
  })

  it('ch32-hal → ch32-hal.zip，解包为 vendor/ch32-hal/...', async () => {
    const fetchMock = await stubVendorZip('ch32-hal')
    const prepared = await prepareExport(v003Config(), v003, { ...DEFAULT_SELECTION, vendorHal: true }, true)
    expect(fetchMock.mock.calls[0][0]).toContain('vendor/ch32-hal.zip')
    expect(prepared.vendorEntries.map((v) => v.path)).toEqual(['vendor/ch32-hal/Cargo.toml'])
  })
})
