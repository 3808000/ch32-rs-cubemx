// src/generated/iwdg.rs（独立看门狗类型别名与初始化函数）
export const IWDG_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件

use ch32_hal as hal;

<% instances.forEach(function(u){ -%>
/// <%- u.id %> 驱动类型（独立看门狗，<%- u.clockSource %> 时钟）
pub type <%- u.typeName %> = hal::wdg::IndependentWatchdog<'static, hal::peripherals::<%- u.id %>>;

/// 初始化 <%- u.id %>（超时 <%- u.timeoutDesc %>）
/// 构造仅配置超时，看门狗保持停止；由应用调用 unleash() 启动、pet() 喂狗（本模块不自动调用）。
pub fn <%- u.initFn %>(peri: hal::Peri<'static, hal::peripherals::<%- u.id %>>) -> <%- u.typeName %> {
    hal::wdg::IndependentWatchdog::new(peri, <%- u.timeoutUs %>)
}
<% }) -%>
`
