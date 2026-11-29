#!/usr/bin/env node
// 生成 public/vendor/{wchble,trouble-host,ecdh-job}.zip：M19 无 blob BLE 导出依赖。
// 内嵌源码 + 原样清单，浏览器 ZIP/目录导出与 verify:build CLI 共用同一份字节。
//
// 用法：node scripts/build-ble-vendor.mjs [--wchble <dir>] [--trouble <dir>]
//          [--trouble-patches <dir>] [--ecdh-job <dir>] [--out <dir>]
//   --wchble           默认 ../reference/wchble-contrib（ch582-m19-main 安全候选快照）
//   --trouble          默认 ../reference/trouble（host + host-macros，M19.5 基线 3aa6fd2）
//   --trouble-patches  默认 patches/trouble-host（按文件名顺序 patch -p1 应用）
//   --ecdh-job         默认 ../reference/m19-ecdh-job（分步 P-256 作业 crate）
//
// 产物：
//   public/vendor/*.zip                —— 导出层内嵌的源码
//   public/vendor/manifest.json        —— 每个 zip 与每个源文件的 SHA-256（可复现性凭据）
// manifest 由 vitest（tests/bleSecurityCodegen.test.ts）核对，防止 zip 与补丁漂移。
import { spawnSync } from 'node:child_process'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function argOf(name, fallback) {
  const i = process.argv.indexOf(name)
  const value = i >= 0 ? process.argv[i + 1] : fallback
  return value ? path.resolve(value) : undefined
}

const wchbleDir = argOf('--wchble')
const troubleDir = argOf('--trouble', path.join(root, '../reference/trouble'))
const patchDir = argOf('--trouble-patches', path.join(root, 'patches/trouble-host'))
const ecdhJobDir = argOf('--ecdh-job')
const bundledDir = path.join(root, 'public/vendor')
const outDir = argOf('--out', bundledDir)

const sha256 = (buf) => crypto.createHash('sha256').update(buf).digest('hex')

/** 带哈希记账的 zip 写入器：条目内容与 sha256 一一对应，供 manifest 使用。 */
function makeWriter() {
  const zip = new JSZip()
  const digests = new Map()
  const add = (name, buf) => {
    zip.file(name, buf, { createFolders: false, date: new Date("2000-01-01T00:00:00Z") })
    digests.set(name, sha256(buf))
  }
  /** 递归加入目录，条目名 `<prefix>/<rel>`（跳过 .git / target）。 */
  const addDir = (dir, prefix, skip = () => false) => {
    let count = 0
    const walk = (current, rel) => {
      for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
        if (entry.name === '.git' || entry.name === 'target') continue
        const full = path.join(current, entry.name)
        const r = rel ? `${rel}/${entry.name}` : entry.name
        if (skip(r)) continue
        if (entry.isDirectory()) walk(full, r)
        else {
          add(`${prefix}/${r}`, fs.readFileSync(full))
          count++
        }
      }
    }
    walk(dir, '')
    return count
  }
  const addFile = (file, entryName) => {
    if (!fs.existsSync(file)) return 0
    add(entryName, fs.readFileSync(file))
    return 1
  }
  return { add, addDir, addFile, digests, zipFor: () => zip }
}

async function copyBundledSources(writer, archive, prefix) {
  const input = path.join(bundledDir, archive)
  const zip = await JSZip.loadAsync(fs.readFileSync(input))
  const files = Object.values(zip.files)
    .filter((entry) => !entry.dir && entry.name.startsWith(prefix))
    .sort((a, b) => (a.name < b.name ? -1 : 1))
  if (!files.some((entry) => entry.name === prefix + 'Cargo.toml')) {
    throw new Error(`缺少 ${prefix} 的源码快照（${input}）`)
  }
  for (const entry of files) {
    writer.add(entry.name, await entry.async('nodebuffer'))
  }
  return files.length
}

async function writeZip(zip, digests, fileName) {
  fs.mkdirSync(outDir, { recursive: true })
  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  })
  fs.writeFileSync(path.join(outDir, fileName), buf)
  const files = [...digests.entries()]
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([entry, digest]) => ({ path: entry, sha256: digest }))
  return { buf, files }
}

/** 把 trouble 树复制到临时目录并应用补丁；返回应用记录与是否全部成功。 */
function patchTrouble() {
  if (!fs.existsSync(patchDir)) return { dir: troubleDir, applied: [], ok: true }
  const patches = fs
    .readdirSync(patchDir)
    .filter((name) => name.endsWith('.patch'))
    .sort()
  if (patches.length === 0) return { dir: troubleDir, applied: [], ok: true }
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'm195-trouble-'))
  for (const entry of fs.readdirSync(troubleDir)) {
    if (entry === '.git' || entry === 'target') continue
    fs.cpSync(path.join(troubleDir, entry), path.join(tmp, entry), { recursive: true })
  }
  const applied = []
  let ok = true
  for (const name of patches) {
    const res = spawnSync('patch', ['-p1', '--forward', '-i', path.join(patchDir, name)], {
      cwd: tmp,
      encoding: 'utf8',
    })
    if (res.status !== 0) {
      console.error(`[vendor] 应用补丁失败：${name}\n${res.stdout ?? ''}${res.stderr ?? ''}`)
      ok = false
      break
    }
    applied.push({ name, sha256: sha256(fs.readFileSync(path.join(patchDir, name))) })
  }
  return { dir: tmp, applied, ok }
}

if (wchbleDir && !fs.existsSync(path.join(wchbleDir, 'Cargo.toml'))) {
  console.error(`找不到 wchble：${wchbleDir}`)
  process.exit(1)
}
if (!fs.existsSync(path.join(troubleDir, 'host/Cargo.toml'))) {
  console.error(`找不到 trouble-host：${troubleDir}/host`)
  process.exit(1)
}
if (ecdhJobDir && !fs.existsSync(path.join(ecdhJobDir, 'Cargo.toml'))) {
  console.error(`找不到分步 ECDH 作业 crate：${ecdhJobDir}`)
  process.exit(1)
}

// 先应用补丁：失败时不写任何 zip，避免产出半成品依赖。
const trouble = patchTrouble()
if (!trouble.ok) process.exit(1)
const troubleRoot = trouble.dir

const manifest = {
  note: '由 scripts/build-ble-vendor.mjs 生成；导出层按此字节内嵌 vendor 源码（勿手改 zip）',
  troubleHostBaseRevision: '3aa6fd27b89cd5fc35f5c9b4f0c7f66795a14f70',
  troublePatches: trouble.applied,
  zips: {},
}

// 1) wchble：根 Cargo.toml 自带 [workspace]（members = ["."]），可独立构建；
//    只带 src + 许可/README，不带 examples。
{
  const writer = makeWriter()
  let entries
  if (wchbleDir) {
    entries = writer.addDir(path.join(wchbleDir, 'src'), 'wchble/src')
    entries += writer.addFile(path.join(wchbleDir, 'Cargo.toml'), 'wchble/Cargo.toml')
    entries += writer.addFile(path.join(wchbleDir, 'LICENSE'), 'wchble/LICENSE')
    entries += writer.addFile(path.join(wchbleDir, 'README.md'), 'wchble/README.md')
  } else {
    entries = await copyBundledSources(writer, 'wchble.zip', 'wchble/')
  }
  const written = await writeZip(writer.zipFor(), writer.digests, 'wchble.zip')
  manifest.zips['wchble.zip'] = { sha256: sha256(written.buf), files: written.files }
  console.log(`[vendor] wchble：${entries} 个文件 → public/vendor/wchble.zip`)
}

// 2) trouble-host：host + host-macros（相对路径依赖 ../host-macros）+ 分步 ECDH 作业
//    （相对路径依赖 ../m19-ecdh-job）。清单里 readme 指向仓库根 README，vendor 树没有它 → 去掉该行。
{
  const writer = makeWriter()
  const hostSrc = writer.addDir(path.join(troubleRoot, 'host/src'), 'trouble-host/src')
  const macrosSrc = writer.addDir(path.join(troubleRoot, 'host-macros/src'), 'host-macros/src')
  let manifestText = fs.readFileSync(path.join(troubleRoot, 'host/Cargo.toml'), 'utf8')
  manifestText = manifestText.replace(/^readme\s*=.*\n/m, 'readme = "README.md"\n')
  writer.add('trouble-host/Cargo.toml', Buffer.from(manifestText))
  // build.rs 用配置特性生成 raw 常量模块（缺它会缺 CLIENT_ATT_TABLE_SIZE 等）。
  writer.addFile(path.join(troubleRoot, 'host/build.rs'), 'trouble-host/build.rs')
  writer.addFile(path.join(troubleRoot, 'README.md'), 'trouble-host/README.md')
  writer.addFile(path.join(troubleRoot, 'host-macros/Cargo.toml'), 'host-macros/Cargo.toml')
  let jobEntries
  if (ecdhJobDir) {
    jobEntries = writer.addDir(path.join(ecdhJobDir, 'src'), 'm19-ecdh-job/src')
    jobEntries += writer.addFile(path.join(ecdhJobDir, 'Cargo.toml'), 'm19-ecdh-job/Cargo.toml')
    for (const name of ['LICENSE-APACHE', 'LICENSE-MIT', 'README.md']) {
      jobEntries += writer.addFile(path.join(ecdhJobDir, name), `m19-ecdh-job/${name}`)
    }
  } else {
    jobEntries = await copyBundledSources(writer, 'trouble-host.zip', 'm19-ecdh-job/')
  }
  let extra = 0
  for (const name of ['LICENSE-APACHE', 'LICENSE-MIT']) {
    extra += writer.addFile(path.join(troubleRoot, name), `trouble-host/${name}`)
    extra += writer.addFile(path.join(troubleRoot, name), `host-macros/${name}`)
  }
  const written = await writeZip(writer.zipFor(), writer.digests, 'trouble-host.zip')
  manifest.zips['trouble-host.zip'] = { sha256: sha256(written.buf), files: written.files }
  console.log(
    `[vendor] trouble-host：host ${hostSrc} + macros ${macrosSrc} 个源文件 + 作业 ${jobEntries} 个源文件 + ${extra} 个许可 → public/vendor/trouble-host.zip`,
  )
}

fs.writeFileSync(path.join(outDir, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`)
console.log(`[vendor] manifest.json：${trouble.applied.length} 个 trouble 补丁 + 2 个 zip 哈希`)