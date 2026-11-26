// M19 19.4：wchble 导出依赖的锁定版本与打包约定。
// 导出物通过 public/vendor/*.zip 内嵌源码（浏览器 ZIP、目录导出与 verify:build 共用同一份 zip）。
/** 已验收的 wchble 本地提交（ch582-m19-main）。 */
export const WCHBLE_VENDOR_REV = '88cca91'
/** Trouble Host 检出（reference/trouble，下载解包，无 git 元数据）。 */
export const TROUBLE_VENDOR_REV = '3aa6fd2'
export const WCHBLE_VENDOR_ZIP = 'wchble.zip'
export const TROUBLE_VENDOR_ZIP = 'trouble-host.zip'
/** 生成 zip 的 npm 脚本（构建/打包缺失时提示）。 */
export const BLE_VENDOR_SCRIPT = 'vendor:ble'