// src/generated/complementary_pwm.rs（高级定时器互补 PWM，带死区）
// HAL 真值：reference/ch32-hal a0863eb src/timer/complementary_pwm.rs / simple_pwm.rs / low_level.rs
// - PwmPin::new_chN::<REMAP> / ComplementaryPwmPin::new_chN::<REMAP> 同时写 AFIO remap 与 AF 推挽
// - ComplementaryPwm::new(peri, ch1, ch1n, ch2, ch2n, ch3, ch3n, ch4(None), Hertz, CountingMode)
//   内部先设频并启动计数器，随后才开启各通道 OCxPE 预装载
// - set_dead_time(ticks) 按定时器输入时钟 ticks 量化写入 CKD/DTG；set_duty 需在 enable 前写入，
//   并在启动阶段用一次 set_frequency 触发 UG，把预装载 CCR 搬入影子寄存器
export const COMPLEMENTARY_PWM_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
// 互补 PWM（主输出 + 互补输出，固定边沿对齐向上计数，死区由硬件插入）；不开中断。

use ch32_hal as hal;

<% instances.forEach(function(u){ -%>
/// <%- u.id %> 互补 PWM 驱动类型（<%- u.clockDesc %>）
pub type <%- u.typeName %> = hal::timer::complementary_pwm::ComplementaryPwm<'static, hal::peripherals::<%- u.id %>>;

/// 初始化 <%- u.id %> 互补 PWM（<%- u.paramDesc %>）
/// 死区一次按 ticks 配置；先写全部通道占空比并触发更新事件装载 CCR 预装载，最后统一 enable。
pub fn <%- u.initFn %>(<%- u.params %>) -> <%- u.typeName %> {
<% u.channels.forEach(function(c){ -%>
    let <%- c.mainIdent %> = hal::timer::simple_pwm::PwmPin::new_<%- c.mainIdent %>::<<%- u.remap %>>(<%- c.mainIdent %>);
    let <%- c.compIdent %> = hal::timer::complementary_pwm::ComplementaryPwmPin::new_<%- c.mainIdent %>::<<%- u.remap %>>(<%- c.compIdent %>);
<% }) -%>
    let mut pwm = hal::timer::complementary_pwm::ComplementaryPwm::new(
        peri,
        <%- u.slots.join(', ') %>,
        hal::time::Hertz(<%- u.frequencyHz %>),
        hal::timer::low_level::CountingMode::EdgeAlignedUp,
    );
    // 死区按定时器输入时钟 ticks 精确一次配置（HAL 内部量化选择 CKD/DTG）
    pwm.set_dead_time(<%- u.deadTimeTicks %>);
<% u.channels.forEach(function(c){ -%>
    pwm.set_duty(hal::timer::Channel::<%- c.variant %>, <%- c.compare %>);
<% }) -%>
    // HAL 构造在启动计数器后才开启 OCxPE；再设频一次触发 UG，把 CCR 预装载值搬入影子寄存器
    pwm.set_frequency(hal::time::Hertz(<%- u.frequencyHz %>));
<% u.channels.forEach(function(c){ -%>
    pwm.enable(hal::timer::Channel::<%- c.variant %>);
<% }) -%>
    pwm
}
<% }) -%>
`
