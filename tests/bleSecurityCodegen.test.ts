// M19.5 安全接入契约（生成期）：Trouble 安全 + legacy 兼容、受保护 GATT、
// RPA 修复与分步 ECDH 的生成物不变量，以及依赖可复现凭据（vendor 清单）。
// 这些断言保护「正式导出」这一层：改了模板/依赖而破坏安全契约时立刻红灯。
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import JSZip from 'jszip'
import { describe, expect, it } from 'vitest'
import { generateProject } from '@/model/codegen'
import { getDeviceData } from '@/model/device'
import { defaultClock, presetToConfig } from '@/model/clock'
import { DEFAULT_BLE_CONFIG } from '@/model/types'
import type { CodegenResult, ProjectConfig } from '@/model/types'
import {
  TROUBLE_VENDOR_PATCHES,
  TROUBLE_VENDOR_ZIP,
  WCHBLE_VENDOR_ZIP,
} from '@/model/codegen/ch5xx/bleVendor'
import { EMBASSY_CRYPTO_REV } from '@/model/codegen/ch5xx/halRev'

const chip = 'CH582M'
const data = getDeviceData(chip)
const preset = data.clock.presets.find((p) => p.id === data.peripherals.ble?.clockPreset) ?? data.clock.presets[0]

function config(ble = true): ProjectConfig {
  return {
    version: 1,
    chip,
    halBackend: 'ch5xx-hal',
    projectName: 'm195-security',
    pins: [],
    naming: { prefix: '' },
    clock: presetToConfig(data.clock, preset, defaultClock(data.clock)),
    peripherals: {},
    features: { embassy: false, debugPrint: true, ...(ble ? { ble: true } : {}) },
    hal: { rev: 'x' },
    ble: { ...DEFAULT_BLE_CONFIG, macSource: 'custom', mac: 'C2:11:22:33:44:55' },
  }
}

function gen(cfg: ProjectConfig): CodegenResult {
  return generateProject(cfg, data, { vendorHal: true })
}

function contentOf(r: CodegenResult, p: string): string {
  const f = r.files.find((x) => x.path === p)
  if (!f) throw new Error(`缺少文件：${p}`)
  return f.content
}

const root = path.resolve(__dirname, '..')
const vendorDir = path.join(root, 'public/vendor')
const manifest = JSON.parse(fs.readFileSync(path.join(vendorDir, 'manifest.json'), 'utf8')) as {
  zips: Record<string, { sha256: string; files: { path: string; sha256: string }[] }>
  troublePatches: { name: string; sha256: string }[]
}

describe('M19.5 BLE 安全生成契约', () => {
  const r = gen(config())

  it('生成 entropy.rs 并在 mod.rs 声明（板端熵源唯一通路）', () => {
    expect(r.errors).toEqual([])
    const paths = r.files.map((f) => f.path)
    expect(paths).toContain('src/generated/entropy.rs')
    expect(contentOf(r, 'src/generated/mod.rs')).toContain('pub mod entropy;')
  })

  it('生成板端熵采集、启动检查和调理器', () => {
    const entropy = contentOf(r, 'src/generated/entropy.rs')
    expect(entropy).toContain('adc.blocking_read(&mut temperature)')
    expect(entropy).toContain('const PERIOD_US: u32 = 500')
    expect(entropy).toContain('Sha256::digest')
    expect(entropy).not.toContain('include_bytes!')
    expect(entropy).not.toMatch(/pub fn (install|take)\(/)
  })

  it('先采集并安装板端熵，再启动 RF 和 Trouble Host', () => {
    const ble = contentOf(r, 'src/generated/ble.rs')
    const start = ble.slice(ble.indexOf('fn start_inner('))
    expect(start).toContain('peripherals.ADC.reborrow()')
    expect(start).toContain('seed.map_err(RunError::Entropy)?')
    expect(start).toContain('if !seed_entropy(soft, &seed)')
    expect(start.indexOf('if !seed_entropy(soft, &seed)')).toBeLessThan(start.indexOf('radio.init('))
    expect(ble).toContain('soft.set_entropy_seed(seed)')
    expect(ble).not.toContain('include_bytes!')
    expect(contentOf(r, 'src/main.rs')).toContain('generated::ble::start()')
  })

  it('设备名中的反斜杠、括号和控制字符可以生成 Rust 常量', () => {
    const project = config()
    project.ble = { ...project.ble!, deviceName: 'Cube\\{A}"\n' }
    const ble = contentOf(gen(project), 'src/generated/ble.rs')
    expect(ble).toContain('pub const DEVICE_NAME: &str = "Cube\\\\{A}\\"\\u{a}";')
    expect(ble).toContain('ready\\r", DEVICE_NAME)')
  })

  it('锁定 BLE 导出的传递依赖及当前工程名', () => {
    const project = { ...config(), projectName: 'M195 Mixed Load' }
    const result = gen(project)
    const cargo = contentOf(result, 'Cargo.toml')
    const lock = contentOf(result, 'Cargo.lock')
    const packageName = cargo.match(/^name = "([^"]+)"/m)?.[1]
    expect(packageName).toBeTruthy()
    expect(lock).toContain(`name = "${packageName}"`)
    expect(lock).not.toContain('cubemx-ble-project')
    expect(lock).toContain('"sha2",')
    expect(lock).toContain('checksum = ')
  })

  it('SMP 公钥包有 69 字节容量，ATT MTU 单独限制为 64', () => {
    const configFile = contentOf(r, '.cargo/config.toml')
    expect(configFile).toContain('TROUBLE_HOST_DEFAULT_PACKET_POOL_MTU = { value = "69", force = true }')
    expect(configFile).toContain('TROUBLE_HOST_ATT_MTU_CAP = { value = "64", force = true }')
    expect(contentOf(r, 'src/generated/ble.rs')).toContain('DefaultPacketPool::MTU >= 69')
  })

  it('Trouble 安全 + legacy 兼容：security/legacy-pairing 开关与不强制 SC-only', () => {
    const cargo = contentOf(r, 'Cargo.toml')
    expect(cargo).toContain('"default-packet-pool", "security", "legacy-pairing"')
    expect(cargo).toContain(`embassy-crypto = { git = "https://github.com/embassy-rs/embassy", rev = "${EMBASSY_CRYPTO_REV}" }`)
    expect(cargo).toContain('embassy-crypto-p256-ecdh')
    const ble = contentOf(r, 'src/generated/ble.rs')
    // 只禁止真实调用（`.set_secure_connections_only(...)`），注释可以提到它
    expect(ble).not.toMatch(/\.set_secure_connections_only\(/)
    // 受保护特征：读/写/CCCD 全部要求加密
    expect(ble.match(/PermissionLevel::EncryptionRequired/g)?.length).toBe(3)
    expect(ble).toContain('connection.set_bondable(true)')
    expect(ble).toContain('GattConnectionEvent::PairingComplete')
    expect(ble).toContain('GattConnectionEvent::Encrypted')
  })

  it('LL 加密：Aes128 + LE Encryption feature 位（缺一不解密）', () => {
    const ble = contentOf(r, 'src/generated/ble.rs')
    expect(ble).toContain('use wchble::crypto::Aes128;')
    expect(ble).toContain('type Aes = Aes128;')
    expect(ble).toContain('Session<Aes128>')
    expect(ble).toContain('1 << FEATURE_LE_ENCRYPTION')
  })

  it('分步 ECDH：真实射频空闲预算 + 每轮一个槽位 + 关节距清零', () => {
    const ble = contentOf(r, 'src/generated/ble.rs')
    for (const hook of [
      'ecdh_sched_budget_us',
      'ecdh_sched_take_slot',
      'ecdh_sched_now_us',
      'ecdh_sched_job_start',
      'ecdh_sched_step',
      'ecdh_sched_dropped',
    ]) {
      expect(ble).toContain(`fn ${hook}(`)
    }
    // 预算来自 idle_gap 的截止时刻（until - now），不是合成常量
    expect(ble).toContain('ECDH_DEADLINE_US.store(until, Ordering::Relaxed)')
    expect(ble).toContain('ECDH_SLOT.store(1, Ordering::Relaxed)')
    // 无连接空闲窗时预算为 0（fail-closed），槽位清零
    expect(ble).toContain('wrapping_sub(ecdh_sched_now_us())')
    expect(ble).toContain('(remaining as i32).max(0)')
    expect(ble).toContain('ECDH_SLOT.store(0, Ordering::Relaxed)')
    // 断开/复位清作业
    expect(ble.match(/trouble_ecdh_sched_reset\(\)/g)?.length).toBeGreaterThanOrEqual(3)
    // 栈拆分：会话构造与连接步进各自成帧
    expect(ble).toContain('fn new_link_session(')
    expect(ble).toContain('fn step_connection(')
    expect(ble.match(/#\[inline\(never\)\]/g)?.length).toBeGreaterThanOrEqual(5)
  })

  it('短连接间隔饿死风险：CONNECT_IND 处按 Setup 需求预警', () => {
    const ble = contentOf(r, 'src/generated/ble.rs')
    expect(ble).toContain('const ECDH_SETUP_NEED_US: u32 = 37_772;')
    expect(ble).toContain('interval_us <= ECDH_SETUP_NEED_US + ECDH_SAFETY_US')
    expect(ble).toContain('diag::event(0x4e, interval_us)')
  })

  it('P-256 分步作业与 trouble 依赖按实测 profile 固定', () => {
    const cargo = contentOf(r, 'Cargo.toml')
    expect(cargo).toContain('small-ll-buffers')
    expect(cargo).toContain('small-hci-buffers')
    expect(cargo).toContain('link-flash')
    expect(cargo).toContain('crypto-flash')
    for (const crate of ['p256', 'primeorder', 'crypto-bigint', 'm19-ecdh-job']) {
      expect(cargo).toContain(`[profile.release.package.${crate}]`)
    }
    expect(cargo).toContain('zeroize = { version = "1", default-features = false }')
  })

  it('BLE 默认关闭：未启用时不生成安全/熵文件与依赖', () => {
    const off = gen(config(false))
    expect(off.errors).toEqual([])
    const paths = off.files.map((f) => f.path)
    for (const p of ['src/generated/ble.rs', 'src/generated/entropy.rs', 'src/generated/diag.rs', 'src/generated/board.rs']) {
      expect(paths).not.toContain(p)
    }
    const cargo = contentOf(off, 'Cargo.toml')
    expect(cargo).not.toContain('wchble')
    expect(cargo).not.toContain('trouble-host')
    expect(cargo).not.toContain('embassy-crypto')
  })
})

describe('M19.5 依赖可复现（vendor 清单）', () => {
  it('zip 字节与 manifest.json 的 SHA-256 一致', () => {
    for (const zip of [WCHBLE_VENDOR_ZIP, TROUBLE_VENDOR_ZIP]) {
      const bytes = fs.readFileSync(path.join(vendorDir, zip))
      const digest = crypto.createHash('sha256').update(bytes).digest('hex')
      expect(digest).toBe(manifest.zips[zip].sha256)
    }
  })

  it('manifest 记录 Trouble 安全补丁', () => {
    expect(manifest.troublePatches.map((p) => p.name)).toEqual([...TROUBLE_VENDOR_PATCHES])
    for (const name of TROUBLE_VENDOR_PATCHES) {
      const file = path.join(root, 'patches/trouble-host', name)
      expect(fs.existsSync(file)).toBe(true)
      const digest = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex')
      expect(manifest.troublePatches.find((p) => p.name === name)!.sha256).toBe(digest)
    }
  })

  it('trouble-host.zip 含 RPA 保留与分步 ECDH 的实物，且带分步作业 crate', async () => {
    const zip = await JSZip.loadAsync(fs.readFileSync(path.join(vendorDir, TROUBLE_VENDOR_ZIP)))
    const names = Object.keys(zip.files)
    expect(names).toContain('m19-ecdh-job/Cargo.toml')
    expect(names).toContain('m19-ecdh-job/src/lib.rs')
    const connection = (await zip.file('trouble-host/src/connection_manager.rs')!.async('string'))
    expect(connection).toContain('let peer_rpa = resolvable_addrs.peer.or_else(')
    expect(connection).toContain('SecurityEventData::EcdhReady')
    const security = await zip.file('trouble-host/src/security_manager/mod.rs')!.async('string')
    expect(security).toContain('ecdh_sched_take_slot')
    expect(security).toContain('packet_data.len() < Self::HEADER_SIZE')
    expect(connection).toContain('config::ATT_MTU_CAP')
    expect(security).toContain('pub extern "Rust" fn trouble_ecdh_sched_reset()')
    const peripheral = await zip.file('trouble-host/src/security_manager/pairing/peripheral.rs')!.async('string')
    expect(peripheral).toContain('WaitingDhKey')
    expect(peripheral).toContain('resume_after_dh_key')
    // 台架探针不得随正式依赖出厂
    expect(security).not.toContain('m195_smp_command')
    expect(security).not.toContain('m195_observe_acl')
    const wch = await JSZip.loadAsync(fs.readFileSync(path.join(vendorDir, WCHBLE_VENDOR_ZIP)))
    const link = await wch.file('wchble/src/hci/link.rs')!.async('string')
    expect(link).not.toContain('m195_ltk_rejected')
  })

  it('依赖清单里每个文件都有 sha256（审计用）', () => {
    for (const zip of [WCHBLE_VENDOR_ZIP, TROUBLE_VENDOR_ZIP]) {
      const files = manifest.zips[zip].files
      expect(files.length).toBeGreaterThan(40)
      for (const entry of files) expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/)
    }
  })
})