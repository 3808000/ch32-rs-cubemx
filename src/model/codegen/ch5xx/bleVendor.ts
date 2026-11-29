// M19.5：wchble 导出依赖的锁定版本与打包约定。
// 导出物通过 public/vendor/*.zip 内嵌源码（浏览器 ZIP、目录导出与 verify:build 共用同一份 zip）。
// 每个 zip 的 SHA-256 与逐文件清单见 public/vendor/manifest.json（npm run vendor:ble 生成，
// tests/bleSecurityCodegen.test.ts 校验）——这是「依赖可复现」的实际凭据。

/** wchble 快照（本地 ch582-m19-main 安全候选；上游无对应 rev，见 patches/wchble/PROVENANCE.md）。 */
export const WCHBLE_VENDOR_REV = 'ch582-m19-main@8aeb9cf-snapshot'
/** Trouble Host 基线（vendor 树以该检出为准，再应用 patches/trouble-host/*.patch）。 */
export const TROUBLE_VENDOR_REV = '3aa6fd2'
/** 应用到 trouble-host 的补丁（顺序敏感：RPA 保留 → 分段 ECDH → SMP 包池与 ATT MTU）。 */
export const TROUBLE_VENDOR_PATCHES = [
  '0001-retain-peer-rpa.patch',
  '0002-segmented-ecdh.patch',
  '0003-smp-buffer-and-att-mtu-cap.patch',
] as const
/** 分步 P-256 作业 crate（trouble-host 以 path 依赖 ../m19-ecdh-job）。 */
export const ECDH_JOB_VENDOR_REV = 'm195-ecdh-job-snapshot'
export const WCHBLE_VENDOR_ZIP = 'wchble.zip'
export const TROUBLE_VENDOR_ZIP = 'trouble-host.zip'
/** 生成 zip 与哈希清单的 npm 脚本（构建/打包缺失时提示）。 */
export const BLE_VENDOR_SCRIPT = 'vendor:ble'
/** vendor 哈希清单（相对 public/）。 */
export const BLE_VENDOR_MANIFEST = 'vendor/manifest.json'
