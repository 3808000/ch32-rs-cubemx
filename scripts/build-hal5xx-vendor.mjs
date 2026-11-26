#!/usr/bin/env node
// 把本机 ch5xx-hal 打包为 public/vendor/ch5xx-hal.zip，
// 供浏览器导出时内嵌进工程（path 依赖，开箱即可查阅源码/离线编译）。
// ch5xx-ble shim 已归档（archive/m18-ble-shim）：不再打包，BLE 导出由 wchble 后端接管（M19 19.4）。
// 用法：node scripts/build-hal5xx-vendor.mjs [--hal <dir>] [--data <dir>]
//   --hal  默认 ../reference/ch5xx-hal
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import JSZip from 'jszip'

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')

function argOf(name, fallback) {
  const i = process.argv.indexOf(name)
  return path.resolve(i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback)
}

const halDir = argOf('--hal', path.join(root, '../reference/ch5xx-hal'))
// ch5xx-hal 的 build.rs 读取 `$CARGO_MANIFEST_DIR/../ch5xx-data/data`（兄弟目录，非 crate 依赖）；
// vendor 树里必须同时内嵌 vendor/ch5xx-data，否则 cargo build 在 HAL build.rs 直接 panic。
const dataDir = argOf('--data', process.env.CH5XX_DATA_DIR ?? path.join(path.dirname(halDir), 'ch5xx-data'))

if (!fs.existsSync(path.join(halDir, 'Cargo.toml'))) {
  console.error(`找不到 ch5xx-hal：${halDir}`)
  process.exit(1)
}

/** 把目录追加进 zip，条目名为 <prefix>/...（跳过 .git / target）；返回文件数。 */
function addDir(zip, dir, prefix) {
  let count = 0
  function walk(current, rel) {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.name === '.git' || entry.name === 'target') continue
      const full = path.join(current, entry.name)
      const r = rel ? `${rel}/${entry.name}` : entry.name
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

async function writeZip(zip, fileName) {
  const outDir = path.join(root, 'public/vendor')
  fs.mkdirSync(outDir, { recursive: true })
  const buf = await zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  })
  fs.writeFileSync(path.join(outDir, fileName), buf)
  return buf
}

// 1) ch5xx-hal（上游 tarball/克隆）+ ch5xx-data（HAL build.rs 的兄弟数据目录）
{
  const zip = new JSZip()
  const count = addDir(zip, halDir, 'ch5xx-hal')
  let dataCount = 0
  if (fs.existsSync(path.join(dataDir, 'data'))) {
    dataCount = addDir(zip, dataDir, 'ch5xx-data')
  } else {
    console.warn(`[vendor] 警告：找不到 ch5xx-data（${dataDir}）；vendor 树中的 HAL build.rs 会失败`)
  }
  const buf = await writeZip(zip, 'ch5xx-hal.zip')
  console.log(
    `[vendor] ch5xx-hal：${count} 个文件 + ch5xx-data ${dataCount} 个文件 → public/vendor/ch5xx-hal.zip（${(buf.length / 1024 / 1024).toFixed(2)} MB）`,
  )
}
