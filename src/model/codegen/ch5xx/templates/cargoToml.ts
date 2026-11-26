// 单核 Cargo.toml（ch5xx-hal，M17 契约 D2 两档矩阵；BLE shim 已归档）。
// blocking：["ch582", "rt", "memory-x"]
// embassy ：+ ["embassy", "time-driver-tmr0"] + embassy-executor 0.10 / embassy-time 0.5.1 + [patch.crates-io]
// 整个文件包在生成标记区内：重新导出只替换区内内容，区外用户依赖/profile 保留。
export const CARGO_TOML_TPL = `# >>> ch32-cubemx generated >>>
# 由 ch32-rs-CubeMX 生成 —— 重新导出只更新标记区内内容（标记区外内容会保留）
[package]
name = "<%- packageName %>"
version = "0.1.0"
edition = "2021"

[[bin]]
name = "<%- packageName %>"
harness = false

[dependencies]
<% if (vendorHal) { -%>
# 完整 ch5xx-hal 源码由导出层内嵌到 vendor/ch5xx-hal，便于直接查阅/跳转
ch5xx-hal = { path = "vendor/ch5xx-hal", default-features = false, features = <%- halFeatures %> }
<% } else { -%>
# ch5xx-hal 未发布 crates.io：git 依赖并锁定 rev（升级 rev 前须重新核对 API）
ch5xx-hal = { git = "<%- halGit %>", rev = "<%- halRev %>", default-features = false, features = <%- halFeatures %> }
<% } -%>
# ch5xx-hal 不 re-export entry：qingke-rt 必须是直接依赖（0.8.4 与 HAL 同代）
qingke-rt = { version = "0.8.4", features = ["highcode"] }
<% if (!ble) { -%>
panic-halt = "1.0"
<% } -%>
# SPI 的 MODE_0/MODE_3 常量来自 embedded-hal 1.0（Config.mode 的类型）
embedded-hal = "1.0"
<% if (ble) { -%>
# M19 19.4：wchble 负责 RF/LL/软 HCI，Trouble Host 负责 GAP/ATT/GATT；无 WCH BLE 二进制。
# 两个 crate 由导出层内嵌到 vendor/（源码 + 生成清单，离线可构建）。
wchble = { path = "vendor/wchble", features = ["ch583", "controller-single-link", "link-flash", "small-hci-buffers", "crypto-flash"] }
trouble-host = { path = "vendor/trouble-host", default-features = false, features = ["peripheral", "gatt", "default-packet-pool"] }
embassy-sync = "0.8"
embassy-time = { version = "0.5.1", default-features = false, features = ["tick-hz-1_000_000"] }
embassy-time-driver = "0.2"
embassy-futures = "0.1"
heapless = "0.9"
static_cell = "2.1"
critical-section = "1.2"
portable-atomic = { version = "1.11", features = ["critical-section"] }
<% } -%>
<% if (embassy) { -%>
embassy-executor = { version = "0.10.0", features = ["platform-riscv32", "executor-thread", "portable-atomic"] }
embassy-time = { version = "0.5.1", features = ["tick-hz-1_000_000"] }
portable-atomic = { version = "1.11", features = ["critical-section"] }
<% } -%>

[profile.release]
panic = "abort"
opt-level = "z"
lto = true
codegen-units = 1

# 调试档位（GDB 符号；.vscode/launch.json 的 preLaunchTask 使用）
[profile.release-debug]
inherits = "release"
debug = 2
strip = false
<% if (embassy) { -%>

# 逐字照 reference/ch5xx-hal/examples/ch582/Cargo.toml：embassy 0.10/0.5 与本 HAL 需要同一 git rev
[patch.crates-io]
embassy-executor = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-executor-timer-queue = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-sync = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-time = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-time-driver = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-time-queue-utils = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-usb = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
embassy-usb-driver = { git = "<%- embassyGit %>", rev = "<%- embassyRev %>" }
<% } -%>
# <<< ch32-cubemx generated <<<
`