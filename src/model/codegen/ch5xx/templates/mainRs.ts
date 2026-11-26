// src/main.rs（用户区，仅首次生成；blocking / embassy 两种入口）
// ch5xx 差异（D4）：
// - embassy 档用 #[embassy_executor::main(entry = "qingke_rt::entry")]，**无** hal::embassy::init（hal::init 内部完成）；
// - BLE shim 已归档：不再生成 BLE busy-poll 入口。
export const MAIN_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 本文件为用户区，重新导出不会覆盖
#![no_std]
#![no_main]
<% if (embassy) { -%>
// embassy 档需要 nightly：embassy 的 impl_trait_in_assoc_type
#![feature(impl_trait_in_assoc_type)]
<% } -%>

<% if (ble) { -%>
// BLE 档：panic handler 与启动接线都在生成区（src/generated/ble.rs）。
use ch5xx_hal as hal;
<% } else { -%>
use {ch5xx_hal as hal, panic_halt as _};
<% } -%>

mod generated;

<% if (ble) { -%>
#[qingke_rt::entry]
fn main() -> ! {
    // 板级初始化（80MHz + 外部 32.768kHz）、射频/链路与 Trouble Host 都在生成区。
    generated::ble::start()
}
<% } else if (embassy) { -%>
#[embassy_executor::main(entry = "qingke_rt::entry")]
async fn main(_spawner: embassy_executor::Spawner) -> ! {
    let p = <% if (clockUsed) { %>hal::init(hal::Config { rcc: generated::clock::config() })<% } else { %>hal::init(hal::Config::default())<% } %>;

    // —— 用户代码区（生成器永不覆盖本文件）——
    let g = generated::init(p);
    let _ = &g;
    loop {
        // TODO: 你的逻辑
        embassy_time::Timer::after_millis(1000).await; // 异步延时示例，可删
    }
}
<% } else { -%>
#[qingke_rt::entry]
fn main() -> ! {
    let p = <% if (clockUsed) { %>hal::init(hal::Config { rcc: generated::clock::config() })<% } else { %>hal::init(hal::Config::default())<% } %>;

    // —— 用户代码区（生成器永不覆盖本文件）——
    let g = generated::init(p);
    let _ = &g;
    loop {
        // TODO: 你的逻辑
    }
}
<% } -%>
`