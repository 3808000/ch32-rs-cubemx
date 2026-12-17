// src/generated/timer.rs（定时器周期更新中断驱动与 ISR）
// HAL 真值：reference/ch32-hal a0863eb
// - low_level::Timer::new / set_frequency / clear_update_interrupt / enable_update_interrupt / start
// - ISR 用 pac::timer::Bctm 读 intfr.uif，并写 Intfr(0xfffe) 清 UIF
//   （与 examples/ch32v467/src/bin/hal_timer.rs 一致）
// - 中断向量使能与优先级由 irq.rs / NVIC 配置负责，本模块只配置 UIE 并 unpend
export const TIMER_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件

use core::sync::atomic::{AtomicU32, Ordering};

use ch32_hal as hal;
use hal::interrupt::typelevel::Interrupt;

<% instances.forEach(function(u){ -%>
/// <%- u.id %> 更新中断累计计数（ISR 只做 load/store + wrapping_add，无用户回调）。
static <%- u.staticName %>: AtomicU32 = AtomicU32::new(0);

/// <%- u.id %> 更新中断处理：仅清 Bctm UIF 并累加计数。
pub struct <%- u.handlerType %>;

impl hal::interrupt::typelevel::Handler<hal::interrupt::typelevel::<%- u.irq %>> for <%- u.handlerType %> {
    unsafe fn on_interrupt() {
        let regs = unsafe {
            hal::pac::timer::Bctm::from_ptr(<hal::peripherals::<%- u.id %> as hal::timer::CoreInstance>::regs())
        };
        if regs.intfr().read().uif() {
            // Bctm 中断标志写 0 清除：0xfffe 仅清 UIF，其余标志位保持不变
            regs.intfr().write_value(hal::pac::timer::regs::Intfr(0xfffe));
            let next = <%- u.staticName %>.load(Ordering::Relaxed).wrapping_add(1);
            <%- u.staticName %>.store(next, Ordering::Relaxed);
        }
    }
}

/// <%- u.id %> 周期更新中断驱动（底层 Timer 随结构体保存在 Generated.<%- u.id.toLowerCase() %>）。
pub struct <%- u.typeName %> {
    timer: hal::timer::low_level::Timer<'static, hal::peripherals::<%- u.id %>>,
}

impl <%- u.typeName %> {
    /// 读取已处理的更新中断次数（u32 回绕）。多个溢出可能合并为一次中断。
    pub fn update_count(&self) -> u32 {
        <%- u.staticName %>.load(Ordering::Relaxed)
    }

    /// 底层 HAL 定时器只读引用（应用可按需停止/改频，Timer 所有权仍在本结构体）。
    pub fn timer(&self) -> &hal::timer::low_level::Timer<'static, hal::peripherals::<%- u.id %>> {
        &self.timer
    }
}

/// 初始化 <%- u.id %> 周期更新中断（<%- u.clockDesc %>，<%- u.periodDesc %>）
/// 时序对齐锁定 HAL 示例：设频 → 清 UIF → 清计数 → unpend → 使能 UIE → start。
/// 中断向量使能由 irq.rs / NVIC 配置在初始化完成后负责。
pub fn <%- u.initFn %>(<%- u.params %>) -> <%- u.typeName %> {
    let timer = hal::timer::low_level::Timer::new(peri);
    timer.set_frequency(hal::time::Hertz(<%- u.frequencyHz %>));
    timer.clear_update_interrupt();
    <%- u.staticName %>.store(0, Ordering::Relaxed);
    hal::interrupt::typelevel::<%- u.irq %>::unpend();
    timer.enable_update_interrupt(true);
    timer.start();
    <%- u.typeName %> { timer }
}
<% }) -%>
`
