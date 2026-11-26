#!/usr/bin/env node
// 生成 public/vendor/{wchble,trouble-host}.zip：M19 19.4 无 blob BLE 导出依赖。
// 内嵌源码 + 原样清单，浏览器 ZIP/目录导出与 verify:build CLI 共用同一份字节。
// 用法：node scripts/build-ble-vendor.mjs [--wchble <dir>] [--trouble <dir>] [--out <dir>]
//   --wchble  默认 ../reference/wchble-contrib（ch582-m19-main @ 88cca91）
//   --trouble 默认 ../reference/trouble（host + host-macros）
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function argOf(name, fallback) {
  const i = process.argv.indexOf(name)
  return path.resolve(i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback)
}

const wchbleDir = argOf('--wchble', path.join(root, '../reference/wchble-contrib'))
const troubleDir = argOf('--trouble', path.join(root, '../reference/trouble'))
const outDir = argOf('--out', path.join(root, 'public/vendor'))

/** 递归加入目录，条目名 `<prefix>/<rel>`（跳过 .git / target / examples）。 */
function addDir(zip, dir, prefix, skip = () => false) {
  let count = 0
  function walk(current, rel) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'target') continue
      const full = path.join(current, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
      if (skip(r)) continue
      if (entry.isDirectory()) walk(full, r)
      else {
        zip.file(`${prefix}/${r}`, fs.readFileSync(full))
        count++
      }
    }
  }
  walk(dir, '')
  return count
}

function addFile(zip, file, entryName) {
  if (!fs.existsSync(file)) return 0
  zip.file(entryName, fs.readFileSync(file))
  return 1
}

async function writeZip(zip, fileName) {
  fs.mkdirSync(outDir, { recursive: true })
  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 9 },
  })
  fs.writeFileSync(path.join(outDir, fileName), buf)
  return buf
}

if (!fs.existsSync(path.join(wchbleDir, 'Cargo.toml'))) {
  console.error(`找不到 wchble：${wchbleDir}`)
  process.exit(1)
}
if (!fs.existsSync(path.join(troubleDir, 'host/Cargo.toml'))) {
  console.error(`找不到 trouble-host：${troubleDir}/host`)
  process.exit(1)
}

// 1) wchble：根 Cargo.toml 自带 [workspace]（members = ["."]），可独立构建；
//    只带 src + 许可/README，不带 examples。
{
  const zip = new JSZip()
  const files = addDir(zip, path.join(wchbleDir, 'src'), 'wchble/src')
  let extra = addFile(zip, path.join(wchbleDir, 'Cargo.toml'), 'wchble/Cargo.toml')
  extra += addFile(zip, path.join(wchbleDir, 'LICENSE'), 'wchble/LICENSE')
  extra += addFile(zip, path.join(wchbleDir, 'README.md'), 'wchble/README.md')
  await writeZip(zip, "wchble.zip")
  console.log(`[vendor] wchble：${files} 个源文件 + ${extra} 个清单/许可 → public/vendor/wchble.zip`)
}

// 2) trouble-host：host + host-macros（相对路径依赖 ../host-macros）。
//    清单里 readme 指向仓库根 README，vendor 树没有它 → 去掉该行。
{
  const zip = new JSZip()
  const hostSrc = addDir(zip, path.join(troubleDir, 'host/src'), 'trouble-host/src')
  const macrosSrc = addDir(zip, path.join(troubleDir, 'host-macros/src'), 'host-macros/src')
  let manifest = fs.readFileSync(path.join(troubleDir, 'host/Cargo.toml'), 'utf8')
  // lib.rs 用 include_str!(concat!("../", CARGO_PKG_README)) 引入仓库根 README：
  // 指向 vendor 树内的 README.md，并把该文件一并打包。
  manifest = manifest.replace(/^readme\s*=.*\n/m, 'readme = "README.md"\n')
  zip.file('trouble-host/Cargo.toml', manifest)
  // build.rs 用配置特性生成 raw 常量模块（缺它会缺 CLIENT_ATT_TABLE_SIZE 等）。
  zip.file('trouble-host/build.rs', fs.readFileSync(path.join(troubleDir, 'host/build.rs')))
  zip.file('trouble-host/README.md', fs.readFileSync(path.join(troubleDir, 'README.md')))
  zip.file('host-macros/Cargo.toml', fs.readFileSync(path.join(troubleDir, 'host-macros/Cargo.toml')))
  let extra = 0
  for (const name of ['LICENSE-APACHE', 'LICENSE-MIT']) {
    extra += addFile(zip, path.join(troubleDir, name), `trouble-host/${name}`)
    extra += addFile(zip, path.join(troubleDir, name), `host-macros/${name}`)
  }
  await writeZip(zip, "trouble-host.zip")
  console.log(
    `[vendor] trouble-host：host ${hostSrc} + macros ${macrosSrc} 个源文件 + ${extra} 个许可 → public/vendor/trouble-host.zip`,
  )
}