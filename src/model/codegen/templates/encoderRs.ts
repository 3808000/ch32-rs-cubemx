// src/generated/encoder.rs（定时器正交编码器低层驱动，无中断）
// HAL/PAC 真值：reference/ch32-hal a0863eb timer/low_level.rs + 本地 cargo timer_v3 PAC
// - Timer::new / regs_gp16 / set_input_ti_selection / set_input_capture_mode /
//   set_input_capture_prescaler / set_input_capture_filter / reset / start
// - SMS=3 正交双相四倍频；CC1S/CC2S=01 直连 TI1/TI2，CC1P/CC2P/CC1NP/CC2NP=0 非反相
// - PSC=0 / ARR=0xffff 经 URS=COUNTERONLY + UG 装载影子寄存器
export const ENCODER_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
// 定时器正交编码器（A/B 两相四倍频计数），不开中断。

use ch32_hal as hal;
use hal::timer::{Channel, Channel1Pin, Channel2Pin};
use hal::timer::low_level::{InputCaptureMode, InputTISelection};

<% instances.forEach(function(u){ -%>
/// <%- u.id %> 正交编码器驱动（<%- u.pinDesc %>，输入偏置 <%- u.pull %>，滤波 <%- u.filter %>）
pub struct <%- u.typeName %> {
    timer: hal::timer::low_level::Timer<'static, hal::peripherals::<%- u.id %>>,
    _ch1: hal::gpio::Input<'static>,
    _ch2: hal::gpio::Input<'static>,
}

impl <%- u.typeName %> {
    /// 读取 16 位计数器当前值（四倍频计数，0..=65535 循环）。
    pub fn count(&self) -> u16 {
        self.timer.regs_gp16().cnt().read()
    }

    /// 当前是否递减计数（编码器模式由硬件 DIR 位指示方向）。
    pub fn is_downcounting(&self) -> bool {
        self.timer.regs_gp16().ctlr1().read().dir() == hal::pac::timer::vals::Dir::DOWN
    }

    /// 将 16 位计数器清零。
    pub fn reset(&self) {
        self.timer.reset();
    }
}

/// 初始化 <%- u.id %> 正交编码器
/// 两路 GPIO 配置为输入并由返回值持有，AFIO 选通 remap。
/// PSC=0、ARR=0xffff 经 UG 生效，SMS=3 双相四倍频，TI1/TI2 直连非反相，不使能中断。
pub fn <%- u.initFn %>(
    peri: hal::Peri<'static, hal::peripherals::<%- u.id %>>,
    ch1: hal::Peri<'static, impl Channel1Pin<hal::peripherals::<%- u.id %>, <%- u.remap %>>>,
    ch2: hal::Peri<'static, impl Channel2Pin<hal::peripherals::<%- u.id %>, <%- u.remap %>>>,
) -> <%- u.typeName %> {
    let _ch1 = hal::gpio::Input::new(ch1, hal::gpio::Pull::<%- u.pull %>);
    let _ch2 = hal::gpio::Input::new(ch2, hal::gpio::Pull::<%- u.pull %>);
    hal::pac::AFIO.pcfr1().modify(|w| w.<%- u.remapSetter %>(<%- u.remap %>));
    let timer = hal::timer::low_level::Timer::new(peri);

    // 16 位满量程：写 PSC/ARR 后以 UG 更新事件装载影子寄存器（对齐 HAL set_frequency_inner）
    let regs = timer.regs_gp16();
    regs.psc().write_value(0);
    regs.atrlr().write_value(0xffff);
    let previous_urs = regs.ctlr1().read().urs();
    regs.ctlr1().modify(|r| r.set_urs(hal::pac::timer::vals::Urs::COUNTERONLY));
    regs.swevgr().write(|r| r.set_ug(true));
    regs.ctlr1().modify(|r| r.set_urs(previous_urs));

    // 输入通道直连 TI1/TI2（Normal mapping），非反相，滤波与预分频两路一致
    let filter = hal::pac::timer::vals::FilterValue::from_bits(<%- u.filter %>);
    for channel in [Channel::Ch1, Channel::Ch2] {
        timer.set_input_ti_selection(channel, InputTISelection::Normal);
        timer.set_input_capture_mode(channel, InputCaptureMode::Rising);
        timer.set_input_capture_prescaler(channel, 0);
        timer.set_input_capture_filter(channel, filter);
    }

    // SMS=3：正交双相，TI1/TI2 双边沿四倍频，不使能任何中断
    regs.smcfgr().modify(|w| w.set_sms(3));
    timer.clear_update_interrupt();
    timer.start();
    <%- u.typeName %> { timer, _ch1, _ch2 }
}
<% }) -%>
`
