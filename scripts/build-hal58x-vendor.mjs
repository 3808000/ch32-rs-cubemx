#!/usr/bin/env node
// 把本机 ch58x-hal 克隆打包为 public/vendor/ch58x-hal.zip（仅非 BLE 内容），
// 供浏览器导出与 CLI 验证内嵌；--hal 可指向任意本地 HAL 目录（含已移除 BLE 的副本）。
//
// 跳过 BLE 实现（src/ble）、官方 BLE/Mesh 库与 BLE 示例；libISP583.a 等非 BLE
// 依赖原样保留。Cargo.toml/build.rs/src/lib.rs 只做去掉 BLE 的最小补丁，
// 补丁幂等：已 BLE-free 的输入原样返回。
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')
const i = process.argv.indexOf('--hal')
const halDir = path.resolve(i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : path.join(root, '../reference/ch58x-hal'))

if (!fs.existsSync(path.join(halDir, 'Cargo.toml'))) {
  console.error(`找不到 ch58x-hal：${halDir}`)
  process.exit(1)
}

const BLE_SKIP = new Set([
  'src/ble',
  'vendor/LIBCH58xBLE.a',
  'vendor/LIBCH58xMESHROM.a',
  'vendor/LIBMESH.a',
  'vendor/LIBWCHLWNS.a',
])
const isBleExample = (rel) => /^examples\/ble-[^/]+\.rs$/.test(rel)

// 本仓锁定 ch58x-hal 的 build.rs 链接块（含尾随空行）。
const BLE_LINK_BLOCK = `    if env::var("CARGO_FEATURE_BLE").is_ok() {
        fs::write(out_dir.join("libCH58xBLE.a"), include_bytes!("vendor/LIBCH58xBLE.a")).unwrap();
    }

`

const PATCHERS = {
  // 删除 ble feature 行，并从 default 列表去掉 "ble"；其它 feature 与顺序不动。
  'Cargo.toml': (text) =>
    text
      .replace(/^ble\s*=\s*\[\]\n/m, '')
      .replace(/^(default\s*=\s*\[)([^\]]*)(\])/m, (_, head, body, tail) =>
        head + body.split(',').map((s) => s.trim()).filter((s) => s && s !== '"ble"').join(', ') + tail,
      ),
  // 只移除上面那一块；已移除时原样返回，仅保证文件以换行结尾。
  'build.rs': (text) => {
    const out = text.replace(BLE_LINK_BLOCK, '')
    return out.endsWith('\n') ? out : `${out}\n`
  },
  'src/lib.rs': (text) => text.replace('#[cfg(feature = "ble")]\npub mod ble;\n', ''),
  'README.md': (text) => text.replace('- Basic BLE library support\n', ''),
}

const zip = new JSZip()
let count = 0

function walk(dir, rel) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === '.git' || entry.name === 'target') continue
    const full = path.join(dir, entry.name)
    const r = rel ? `${rel}/${entry.name}` : entry.name
    if (BLE_SKIP.has(r) || isBleExample(r)) continue
    if (entry.isDirectory()) {
      walk(full, r)
      continue
    }
    const data = fs.readFileSync(full)
    zip.file(`ch58x-hal/${r}`, PATCHERS[r] ? Buffer.from(PATCHERS[r](data.toString('utf8'))) : data)
    count++
  }
}
walk(halDir, '')

// 一次轻量自检（只看 ZIP 条目与源文本，不保留已打包 Buffer）：
// build.rs / Cargo.toml 不得残留旧 BLE 入口，非 BLE 依赖 libISP583.a 必须存在，
// 后来新增的 BLE/Mesh 库按文件名直接失败。
const required = ['ch58x-hal/Cargo.toml', 'ch58x-hal/build.rs', 'ch58x-hal/vendor/libISP583.a']
for (const name of required) {
  if (!zip.files[name] || zip.files[name].dir) throw new Error(`包内缺少 ${name}`)
}
const buildRs = PATCHERS['build.rs'](fs.readFileSync(path.join(halDir, 'build.rs'), 'utf8'))
if (/CARGO_FEATURE_BLE|CH58xBLE/.test(buildRs)) throw new Error('build.rs 仍有 BLE 链接入口')
const cargo = PATCHERS['Cargo.toml'](fs.readFileSync(path.join(halDir, 'Cargo.toml'), 'utf8'))
const features = /\[features\]([\s\S]*?)(?:\n\[|$)/.exec(cargo)?.[1] ?? ''
if (/^\s*ble\s*=/m.test(features)) throw new Error('Cargo.toml 仍暴露 ble feature')
if (/"ble"/.test(/^\s*default\s*=\s*\[([^\]]*)\]/m.exec(features)?.[1] ?? '')) {
  throw new Error('Cargo.toml default 仍包含 ble')
}
for (const name of Object.keys(zip.files)) {
  if (/^ch58x-hal\/vendor\/[^/]*(BLE|MESH|LWNS)/.test(name)) throw new Error(`BLE/Mesh 库进入了包：${name}`)
}

const outDir = path.join(root, 'public/vendor')
fs.mkdirSync(outDir, { recursive: true })
const buf = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 6 } })
fs.writeFileSync(path.join(outDir, 'ch58x-hal.zip'), buf)
const libs = Object.keys(zip.files)
  .filter((name) => name.startsWith('ch58x-hal/vendor/') && !zip.files[name].dir)
  .map((name) => name.replace('ch58x-hal/', ''))
  .join(', ')
console.log(`[vendor] ch58x-hal：${count} 个文件 → public/vendor/ch58x-hal.zip（${(buf.length / 1024 / 1024).toFixed(2)} MB）；保留 ${libs}`)