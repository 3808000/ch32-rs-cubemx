// M19.5：wchble + Trouble 单连接 Peripheral 生成模板（CH582M + ch5xx-hal）。
//
// 基线：420 ms 监督时限实机通过的安全候选（M19 契约 §19.5），只把设备名、
// 静态随机地址、广播数据、GATT UUID16、广播间隔与 MTU 参数化。
// 与台架原型的差异（全部为「去掉台架专用、保留实测调度」）：
// - 熵：启动检查和种子采集通过后再启动射频和配对。
// - 保护 GATT：读/写/CCCD 一律 EncryptionRequired（明文访问返回 ATT 0x05）；
// - 分段 ECDH：保留真实射频空闲预算 + 每轮一个段槽位的调度与 P-256 清零；
// - 掉台架探针（SC_PROBE / ACL_TRACE / SMP opcode 追踪 / ADC 采样 / 配对计时块）；
// - 新增短连接间隔饿死预警（Setup 段需要 ≥ 37.8 ms 窗口）。
//
// 生成区每次导出整体重写；src/main.rs 仍是用户区。
export const BLE_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
// wchble（RF/LL/软 HCI + 链路加密）+ Trouble Host（GAP/L2CAP/ATT/GATT/SMP）。
// 安全：LE Secure Connections + LE Legacy Pairing；受保护 GATT；RAM 绑定；
// P-256 ECDH 拆成 67 段，只在射频空闲窗内推进（不含阻塞标量乘法）。
use core::cell::RefCell;
use core::fmt::Write;
use core::future::Future;
use core::pin::Pin;
use core::task::{Context, Poll, Waker};

use embassy_crypto_rustcrypto as _;
use embassy_futures::select::{select, Either};
use embassy_sync::blocking_mutex::raw::NoopRawMutex;
use embassy_time::Duration;
use embassy_time_driver::Driver;
use heapless::Vec;
use portable_atomic::{AtomicU32, AtomicU64, Ordering};
use static_cell::StaticCell;
use trouble_host::prelude::*;
use zeroize::Zeroize;

use wchble::crypto::Aes128;
use wchble::hci::connection::RadioRequest;
use wchble::hci::link::{LinkExtras, RunnerHost};
use wchble::hci::SoftRunner;
use wchble::ll::conn::ConnectParams;
use wchble::ll::ctrl::FEATURE_LE_ENCRYPTION;
use wchble::ll::link::{self, Control, RxResult, Session, X1Snapshot};
use wchble::rand::ChaCha20Drbg;
use wchble::rf::family::ch583::{Ch583Clock, Ch583Radio};
use wchble::rf::txrx::{DmaBuf, MAX_PDU, RX_DMA_MIN};
use wchble::rf::{new_radio_with_dma, LinkRadio, Radio};
use wchble::time::InstantUs;

use crate::generated::{self, board, clock, diag, entropy};

// ---- 工程配置（来自 cube.json 的 ble 节）----
pub const DEVICE_NAME: &str = "<%- name %>";
/// 静态随机地址（LSB first，与 HCI/LL 线上字节序一致）。
const ADDRESS: [u8; 6] = [<%- address %>];
const ADV_DATA: &[u8] = &[<%- advData %>];
const SCAN_DATA: &[u8] = &[<%- scanData %>];
const SERVICE_UUID: u16 = <%- serviceUuid %>;
const NOTIFY_UUID: u16 = <%- notifyUuid %>;
const WRITE_UUID: u16 = <%- writeUuid %>;
const ADV_INTERVAL_MS: u64 = <%- intervalMs %>;
/// ATT MTU 与单包特征值上限（MTU - 3）。
const MTU: u16 = <%- mtu %>;
const VALUE_MAX: usize = <%- valueMax %>;
const ATTRIBUTE_COUNT: usize = <%- attributeCount %>;
const _: () = assert!(trouble_host::config::ATT_MTU_CAP == MTU as usize);
const _: () = assert!(DefaultPacketPool::MTU >= 69);

/// 特征值容量（heap-less 存储，长度由 ATT MTU 决定）。
type Value = Vec<u8, VALUE_MAX>;

/// LL feature 位：Link Layer Encryption（缺它则 LL_START_ENC 不成立）。
const FEATURES: [u8; 8] = [1 << FEATURE_LE_ENCRYPTION, 0, 0, 0, 0, 0, 0, 0];
/// Host 轮询留给射频调度的最小间隔：低于它就不轮询 Host。
const HOST_GUARD_US: u32 = 2_000;
const APP_IDLE_MIN_US: u32 = 5_000;
type IdleTask<'a> = dyn FnMut(&mut generated::Generated, u32) + 'a;
// Longer than the maximum 4 s connection interval. Renewed on every step.
const STEP_LIMIT_US: u32 = 5_000_000;
/// ECDH Setup 段的调度需求（建表 17 886 µs + 校验额度 17 886 µs + 余量 2 000 µs）。
/// 连接间隔短于它时配对永远拿不到足够预算（饿死）——见 connected() 的预警。
const ECDH_SETUP_NEED_US: u32 = 37_772;
// trouble-host 导出的作业复位钩子：控制器复位与断链时清零在途 ECDH 作业。
extern "Rust" {
    fn trouble_ecdh_sched_reset();
}

static SCRATCH: StaticCell<DmaBuf<RX_DMA_MIN>> = StaticCell::new();
static SOFT: StaticCell<SoftRunner> = StaticCell::new();

// ---- 分段 ECDH 调度接口（trouble-host 调用：真实剩余预算 + 每轮一个段槽位）----
// 约定：预算来自射频空闲窗（不是合成值）；没有连接级空闲窗时预算为 0、槽位为 0，
// 作业保持进度（fail-closed），绝不为了「跑完」而超窗执行。
static ECDH_DEADLINE_US: AtomicU32 = AtomicU32::new(0);
static ECDH_SLOT: AtomicU32 = AtomicU32::new(0);
static ECDH_CLOCK: portable_atomic::AtomicPtr<Ch583Clock> = portable_atomic::AtomicPtr::new(core::ptr::null_mut());

#[no_mangle]
pub extern "Rust" fn ecdh_sched_budget_us() -> u32 {
    if ECDH_CLOCK.load(Ordering::Relaxed).is_null() {
        return 0;
    }
    let remaining = ECDH_DEADLINE_US.load(Ordering::Relaxed).wrapping_sub(ecdh_sched_now_us());
    (remaining as i32).max(0) as u32
}

#[no_mangle]
pub extern "Rust" fn ecdh_sched_take_slot() -> u32 {
    ECDH_SLOT.swap(0, Ordering::Relaxed)
}

#[no_mangle]
pub extern "Rust" fn ecdh_sched_now_us() -> u32 {
    let clock = ECDH_CLOCK.load(Ordering::Relaxed);
    if clock.is_null() {
        0
    } else {
        // SAFETY: 只在本固件的单线程射频循环里写这个指针，指向 run() 的 &Ch583Clock。
        unsafe { (*clock).now_us() }
    }
}

// 分段 ECDH 聚合观测（无逐步环形写）。20 个 u32：
// 0 magic, 1 段数, 2 最后阶段, 3 最后预算, 4 最后结果, 5 阻塞次数,
// 6 失败/中止, 7 丢弃事件, 8 Setup 完成, 9 Phase 完成, 10 Affine 完成,
// 11 最大起点 µs, 12 最大单段耗时, 13 最小剩余, 14 近截止(<2000 µs)次数,
// 15 最后剩余, 16 作业起点, 17 作业终点, 18 作业总耗时, 19 保留。
const ECDH_SAFETY_US: u32 = 2_000;
#[no_mangle]
static mut CH582_ECDH_DIAG: [u32; 20] = [0x4543_4448, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, u32::MAX, 0, 0, 0, 0, 0, 0];

fn ecdh_diag(index: usize) -> u32 {
    unsafe { core::ptr::addr_of!(CH582_ECDH_DIAG).cast::<u32>().add(index).read_volatile() }
}

fn ecdh_diag_set(index: usize, value: u32) {
    unsafe { core::ptr::addr_of_mut!(CH582_ECDH_DIAG).cast::<u32>().add(index).write_volatile(value) };
}

#[no_mangle]
pub extern "Rust" fn ecdh_sched_job_start() {
    ecdh_diag_set(0, 0x4543_4448);
    for index in 1..16 {
        ecdh_diag_set(index, 0);
    }
    ecdh_diag_set(13, u32::MAX);
    ecdh_diag_set(16, ecdh_sched_now_us());
    ecdh_diag_set(17, 0);
    ecdh_diag_set(18, 0);
    ecdh_diag_set(19, 0);
}

/// 每次段推进后由 trouble-host 回调（只记录聚合量，不进中断路径）。
#[no_mangle]
pub extern "Rust" fn ecdh_sched_step(
    stage: u32,
    budget: u32,
    outcome: u32,
    start_us: u32,
    elapsed_us: u32,
    remaining_us: u32,
) {
    ecdh_diag_set(1, ecdh_diag(1).wrapping_add(1));
    ecdh_diag_set(2, stage);
    ecdh_diag_set(3, budget);
    ecdh_diag_set(4, outcome);
    ecdh_diag_set(15, remaining_us);
    if outcome == 1 {
        ecdh_diag_set(5, ecdh_diag(5).wrapping_add(1));
    }
    if outcome >= 3 {
        ecdh_diag_set(6, ecdh_diag(6).wrapping_add(1));
    }
    if outcome == 0 && stage <= 2 {
        let index = 8 + stage as usize;
        ecdh_diag_set(index, ecdh_diag(index).wrapping_add(1));
    }
    if start_us > ecdh_diag(11) {
        ecdh_diag_set(11, start_us);
    }
    if elapsed_us > ecdh_diag(12) {
        ecdh_diag_set(12, elapsed_us);
    }
    if remaining_us < ecdh_diag(13) {
        ecdh_diag_set(13, remaining_us);
    }
    if remaining_us <= ECDH_SAFETY_US {
        ecdh_diag_set(14, ecdh_diag(14).wrapping_add(1));
    }
    // 完成/失败只聚合上报一次，不占 40 条事件环。
    if outcome >= 2 && ecdh_diag(19) == 0 {
        ecdh_diag_set(19, 1);
        let start = ecdh_diag(16);
        let start = if start == 0 { start_us } else { start };
        let finish = ecdh_sched_now_us();
        ecdh_diag_set(16, start);
        ecdh_diag_set(17, finish);
        ecdh_diag_set(18, finish.wrapping_sub(start));
        diag::event(0x7a, ecdh_diag(1));
        diag::event(0x7b, ecdh_diag(12));
        diag::event(0x7c, ecdh_diag(5));
        diag::event(0x7d, ecdh_diag(14));
        diag::event(0x7e, ecdh_diag(18));
    }
}

#[no_mangle]
pub extern "Rust" fn ecdh_sched_dropped() {
    ecdh_diag_set(7, ecdh_diag(7).wrapping_add(1));
}

#[inline(never)]
fn init_soft() -> &'static mut SoftRunner {
    SOFT.init_with(SoftRunner::new)
}

#[panic_handler]
fn panic(info: &core::panic::PanicInfo) -> ! {
    diag::event(0xff, info.location().map_or(0, |location| location.line()));
    loop {
        core::hint::spin_loop();
    }
}

static HOST_US: AtomicU64 = AtomicU64::new(0);
const STACK_PAINT: u32 = 0xa5a5_a5a5;
extern "C" {
    static _ebss: u8;
    static _stack_start: u8;
}

fn stack_bottom() -> usize {
    (core::ptr::addr_of!(_ebss) as usize + 3) & !3
}

/// Paint the unused stack region, leaving space below the current frame.
fn paint_stack() {
    let mut address = stack_bottom();
    let top = (diag::stack_pointer() as usize).saturating_sub(0x80) & !3;
    while address < top {
        unsafe { (address as *mut u32).write_volatile(STACK_PAINT) };
        address += 4;
    }
}

// The boundary between painted and touched words gives the high-water mark.
fn stack_used() -> usize {
    let top = core::ptr::addr_of!(_stack_start) as usize;
    let mut address = stack_bottom();
    while address < top {
        if unsafe { (address as *const u32).read_volatile() } != STACK_PAINT {
            break;
        }
        address += 4;
    }
    top - address
}

struct HostClock;

impl Driver for HostClock {
    fn now(&self) -> u64 {
        HOST_US.load(Ordering::Relaxed)
    }

    fn schedule_wake(&self, _at: u64, _waker: &Waker) {
        // The cooperative loop polls frequently and never enters sleep.
    }
}

embassy_time_driver::time_driver_impl!(static HOST_CLOCK: HostClock = HostClock);

// SMP 随机数从通过启动检查的板端种子派生。
static SMP_RNG: critical_section::Mutex<RefCell<Option<ChaCha20Drbg>>> =
    critical_section::Mutex::new(RefCell::new(None));

#[no_mangle]
static CH582_SMP_RNG_DRAWS: AtomicU32 = AtomicU32::new(0);

struct SmpRng;

impl embassy_crypto::driver::Rng for SmpRng {
    fn fill_bytes(bytes: &mut [u8]) {
        critical_section::with(|cs| {
            // 只有在 seed_entropy() 成功后才可能进到这里。
            SMP_RNG
                .borrow(cs)
                .borrow_mut()
                .as_mut()
                .expect("SMP entropy")
                .fill(bytes);
        });
        CH582_SMP_RNG_DRAWS.fetch_add(1, Ordering::Relaxed);
    }
}

embassy_crypto::rng_impl!(SmpRng);

/// 板端熵源接入：控制器 DRBG 与 SMP RNG 都由这一份种子派生。
/// 安装失败时，调用方在射频初始化前结束启动。
#[inline(never)]
fn seed_entropy(soft: &mut SoftRunner, seed: &[u8; 32]) -> bool {
    let installed = soft.set_entropy_seed(seed);
    if !installed {
        // 与现有密钥相同 → 板端源没有给出新鲜熵，不得继续。
        return false;
    }
    let mut smp_seed = [0u8; 32];
    soft.fill_random(&mut smp_seed);
    critical_section::with(|cs| {
        SMP_RNG.borrow(cs).replace(Some(ChaCha20Drbg::from_seed(&smp_seed)));
    });
    smp_seed.zeroize();
    true
}

#[derive(Debug)]
enum RunError {
    Radio(wchble::Error),
    Host(u8),
    Entropy(entropy::EntropyError),
    SeedRejected,
}

impl From<wchble::Error> for RunError {
    fn from(error: wchble::Error) -> Self {
        Self::Radio(error)
    }
}

fn reached(now: u32, deadline: u32) -> bool {
    now.wrapping_sub(deadline) as i32 >= 0
}

struct HostPump<'a> {
    clock: &'a Ch583Clock,
    app: Pin<&'a mut dyn Future<Output = u8>>,
    failure: Option<u8>,
    idle_until: Option<u32>,
    stats: [u32; 64],
}

impl HostPump<'_> {
    /// 轮询软 HCI 与 Host。仅在连接内的射频空闲窗中允许推进一段 ECDH。
    fn poll(&mut self, soft: &mut SoftRunner, until: u32, link_budget: bool) {
        if self.failure.is_some() || reached(self.clock.now_us().wrapping_add(HOST_GUARD_US), until)
        {
            return;
        }
        HOST_US.store(self.clock.now_ticks() / 2, Ordering::Relaxed);
        // The HCI bridge runs before the Host future: commands the Host queues
        // in this poll are delivered on the next one.
        let started = self.clock.now_us();
        diag::poll_start();
        soft.pump_once();
        if reached(self.clock.now_us().wrapping_add(HOST_GUARD_US), until) {
            diag::poll_end(self.clock.now_us().wrapping_sub(started));
            return;
        }
        if link_budget {
            ECDH_DEADLINE_US.store(until, Ordering::Relaxed);
            ECDH_CLOCK.store(self.clock as *const Ch583Clock as *mut Ch583Clock, Ordering::Relaxed);
            ECDH_SLOT.store(1, Ordering::Relaxed);
        }
        let mut context = Context::from_waker(Waker::noop());
        if let Poll::Ready(stage) = self.app.as_mut().poll(&mut context) {
            diag::event(0x31, u32::from(stage));
            self.failure = Some(stage);
        }
        ECDH_SLOT.store(0, Ordering::Relaxed);
        ECDH_CLOCK.store(core::ptr::null_mut(), Ordering::Relaxed);
        diag::poll_end(self.clock.now_us().wrapping_sub(started));
    }
}

impl LinkExtras for &mut HostPump<'_> {
    type Aes = Aes128;

    fn local_features(&self) -> [u8; 8] {
        FEATURES
    }
    fn stat_inc(&mut self, slot: usize) {
        self.stats[slot] = self.stats[slot].wrapping_add(1);
    }
    fn stat_put(&mut self, slot: usize, value: u32) {
        self.stats[slot] = value;
    }
    fn stat_get(&self, slot: usize) -> u32 {
        self.stats[slot]
    }
    fn sec_inc(&mut self, _: usize) {}
    fn sec_put(&mut self, _: usize, _: u32) {}
    fn trace(&mut self, _: u32, _: u32, _: u16, _: u8, _: u8, _: u8, _: u32, _: u32) {}
    fn diag_acl_raw(&mut self, _: u8, _: &[u8], _: bool) {}
    fn diag_acl_plain(&mut self, _: u8, _: &[u8]) {}
    fn diag_control_opcode(&mut self, _: u8) {}
    fn note_bad_pdu(&mut self, _: u8, _: usize) {}
    fn note_rx_frame(&mut self, _: usize) {}
    fn note_rx_oversize(&mut self) {}
    fn note_start_req_queued(&mut self) {}
    fn note_start_rsp_queued(&mut self) {}
    fn diag_skipped_event(&mut self) {}
    fn publish_x1(&mut self, _: &X1Snapshot) {}
    fn idle_gap(&mut self, _: &mut SoftRunner, _: u32, until: u32) {
        self.idle_until = Some(until);
    }
    fn after_close(&mut self, _: &mut SoftRunner) {}
    fn on_disconnect_request(&mut self, _: u8) {}
    fn pre_iteration(&mut self) {}
}

fn run(
    radio: &mut Ch583Radio,
    soft: &mut SoftRunner,
    pump: &mut HostPump<'_>,
    generated: &mut generated::Generated,
    idle: Option<&mut IdleTask<'_>>,
) -> Result<(), RunError> {
    let clock = pump.clock;
    let mut rx = DmaBuf::zeroed();
    let mut tx = DmaBuf::zeroed();
    let mut next_adv = clock.now_us();
    let mut idle = idle;
    diag::event(0x30, 0);
    loop {
        let now = clock.now_us();
        if let Some(stage) = pump.failure {
            return Err(RunError::Host(stage));
        }

        if let Some(RadioRequest::Reset) = soft.bridge.take_radio_request() {
            // 控制器复位：丢弃在途 ECDH 作业（关节距 + 清零）。
            // SAFETY: 同一链接代数内由 trouble-host 提供，内部只清静态作业槽。
            unsafe { trouble_ecdh_sched_reset() };
            if !radio.stop(clock) {
                return Err(wchble::Error::Busy.into());
            }
            soft.bridge.reset_finished();
            soft.reset_radio_stopped();
        }
        let adv = soft.ll.adv;
        if !adv.enabled {
            next_adv = now;
            pump.poll(soft, now.wrapping_add(3_000), false);
            continue;
        }
        if !reached(now, next_adv) {
            pump.poll(soft, next_adv, false);
            continue;
        }
        next_adv = now.wrapping_add(adv.interval_us());
        if let Some((params, end)) = advertise(radio, soft, pump, &mut rx)? {
            let reason = connected(
                radio, soft, pump, &mut rx, &mut tx, params, end, generated, &mut idle,
            )?;
            writeln!(
                generated.ble_console,
                "disconnect={reason:#04x} tx_late={} stack={} ecdh_seg={} ecdh_max={}us ecdh_blocked={}\\r",
                pump.stats[19],
                stack_used(),
                ecdh_diag(1),
                ecdh_diag(12),
                ecdh_diag(5)
            )
            .unwrap();
            next_adv = clock.now_us();
        }
    }
}

fn advertise(
    radio: &mut Ch583Radio,
    soft: &mut SoftRunner,
    pump: &mut HostPump<'_>,
    rx: &mut DmaBuf<RX_DMA_MIN>,
) -> Result<Option<(ConnectParams, u32)>, wchble::Error> {
    let adv = soft.ll.adv;
    let clock = pump.clock;
    let mut pdu = [0; 39];
    let Some(len) = adv.build_adv_ind(&mut pdu) else {
        return Ok(None);
    };
    let mut response = [0; 39];
    let response_len = adv.build_scan_rsp(&mut response).unwrap_or(0);
    radio.set_aa_crc(0x8e89_bed6, 0x55_5555);
    for channel in adv.channels() {
        radio.set_channel(channel)?;
        // SAFETY: The frame remains live for synchronous TX.
        unsafe { radio.tx_basic(clock, &pdu[..len], 0, None) }?;
        let until = clock.now_us().wrapping_add(625);
        let mut arm_times = [0; 2];
        loop {
            let packet = match link::receive(
                radio,
                clock,
                &mut RunnerHost::new(soft, &mut *pump),
                rx,
                until,
                until,
                625,
                &mut arm_times,
            ) {
                RxResult::Packet(packet) => packet,
                RxResult::Missed => break,
                RxResult::Stopped => return Err(wchble::Error::Busy),
            };
            let pdu = &rx.0[..packet.len];
            if response_len != 0 && adv.validate_scan_req(pdu, packet.crc_ok) {
                let scanner = pdu[2..8].try_into().unwrap();
                if soft.scan_request_allowed(scanner, pdu[0] & 0x40 != 0) {
                    let start = radio.response_tx_at(packet.end);
                    // SAFETY: The response buffer remains live through TX.
                    match unsafe {
                        radio.tx_basic(clock, &response[..response_len], 0, Some(start))
                    } {
                        Ok(()) | Err(wchble::Error::Late) => {}
                        Err(error) => return Err(error),
                    }
                    break;
                }
            } else if let Ok(params) =
                ConnectParams::parse(pdu, packet.crc_ok, adv.own_addr, adv.random_addr)
            {
                if soft.admit_connection(params.peer_addr, params.peer_random) {
                    diag::event(0x40, u32::from(params.interval));
                    return Ok(Some((params, packet.end)));
                }
            }
        }
    }
    Ok(None)
}

// 轮询 Host 前先归还控制器临时栈帧。
#[inline(never)]
fn step_connection(
    session: &mut Session<Aes128>,
    pump: &mut HostPump<'_>,
    soft: &mut SoftRunner,
    radio: &mut Ch583Radio,
    clock: &Ch583Clock,
    rx: &mut DmaBuf<RX_DMA_MIN>,
    tx: &mut DmaBuf<MAX_PDU>,
    finish: u32,
) -> Control {
    link::step(session, &mut RunnerHost::new(soft, pump), radio, clock, rx, tx, finish)
}

// 会话初始化单独成帧：连接栈里不再同时容纳 LL 会话构造。
#[inline(never)]
fn new_link_session(
    soft: &mut SoftRunner,
    clock: &Ch583Clock,
    params: ConnectParams,
    end: u32,
) -> Session<Aes128> {
    let mut enc_random = [0; 12];
    soft.fill_random(&mut enc_random);
    Session::new(params, false, end, clock.now_us(), enc_random, FEATURES)
}

// 广播阶段不占用连接会话的栈空间。
#[inline(never)]
fn connected(
    radio: &mut Ch583Radio,
    soft: &mut SoftRunner,
    pump: &mut HostPump<'_>,
    rx: &mut DmaBuf<RX_DMA_MIN>,
    tx: &mut DmaBuf<MAX_PDU>,
    params: ConnectParams,
    end: u32,
    generated: &mut generated::Generated,
    idle: &mut Option<&mut IdleTask<'_>>,
) -> Result<u8, RunError> {
    pump.stats = [0; 64];
    let clock = pump.clock;
    let interval_us = u32::from(params.interval) * 1_250;
    // 记录分步 ECDH 建表阶段可能无法获得足够时间的连接间隔。
    if interval_us != 0 && interval_us <= ECDH_SETUP_NEED_US + ECDH_SAFETY_US {
        diag::event(0x4e, interval_us);
    }
    diag::event(0x41, u32::from(params.timeout));
    let mut session = new_link_session(soft, clock, params, end);
    // Poll Trouble only after the controller step and its bridge have returned.
    loop {
        let finish = clock.now_us().wrapping_add(STEP_LIMIT_US);
        let result = step_connection(
            &mut session,
            pump,
            soft,
            radio,
            clock,
            rx,
            tx,
            finish,
        );
        if let Some(until) = pump.idle_until.take() {
            pump.poll(soft, until, true);
            if let Some(task) = idle.as_deref_mut() {
                let now = clock.now_us();
                if matches!(result, Control::Continue)
                    && !reached(now.wrapping_add(APP_IDLE_MIN_US), until)
                {
                    task(generated, now);
                }
            }
        }
        if let Some(stage) = pump.failure {
            return Err(RunError::Host(stage));
        }
        match result {
            Control::Continue => {}
            Control::Closed(reason) => {
                // 断开：丢弃在途 ECDH 作业（关节距 + 清零）。
                // SAFETY: 同一链接代数内由 trouble-host 提供，内部只清静态作业槽。
                unsafe { trouble_ecdh_sched_reset() };
                diag::event(0x42, u32::from(reason));
                diag::event(0x43, pump.stats[17]); // RX PDUs
                diag::event(0x44, pump.stats[18]); // completed TXs
                diag::event(0x45, pump.stats[19]); // late TXs
                diag::event(0x46, pump.stats[56]); // last RX-to-TX preparation time
                diag::event(0x47, radio.response_tx_at(0));
                diag::event(0x48, pump.stats[54]); // RX completion
                diag::event(0x49, pump.stats[55]); // RX handling
                diag::event(0x4a, pump.stats[58]); // sequence update
                diag::event(0x4b, pump.stats[59]); // payload processing
                diag::event(0x4c, pump.stats[8]); // CRC errors
                return Ok(reason);
            }
            Control::Reset => {
                // SAFETY: 同一链接代数内由 trouble-host 提供，内部只清静态作业槽。
                unsafe { trouble_ecdh_sched_reset() };
                return Ok(0);
            }
            Control::Finish | Control::StopTimeout => return Err(wchble::Error::Busy.into()),
        }
    }
}

/// GATT 服务端：GAP(0x1800) + GATT(0x1801) + 工程配置的服务与两个特征。
/// 受保护特征：读/写/CCCD 均要求链路加密（明文访问由 ATT 返回 0x05）。
async fn host_run(controller: wchble::hci::SoftController, address: [u8; 6]) -> u8 {
    diag::event(0x10, 0);
    let mut resources: HostResources<DefaultPacketPool, 1, 2, 1, 1> = HostResources::new();
    diag::event(0x11, 0);
    // 安全契约：Secure Connections 与 LE Legacy Pairing 都允许（legacy 兼容）。
    // 刻意不调用 trouble 的 set_secure_connections_only：对端只支持 legacy 时仍可配对，
    // 但受保护特征一律要求「已加密」（明文访问由 ATT 返回 0x05）。
    let stack = trouble_host::new(controller, &mut resources)
        .set_random_address(Address::random(address))
        .build();
    diag::event(0x12, 0);
    let mut runner = stack.runner();
    diag::event(0x13, 0);
    let mut peripheral = stack.peripheral();
    diag::event(0x14, 0);

    let mut value_storage = [0; VALUE_MAX];
    let mut write_storage = [0; VALUE_MAX];
    let mut table: AttributeTable<'_, NoopRawMutex, ATTRIBUTE_COUNT> = AttributeTable::new();
    let mut gap = table.add_service(Service::new(0x1800u16));
    gap.add_characteristic_ro(0x2a00u16, DEVICE_NAME);
    gap.build();
    table.add_service(Service::new(0x1801u16)).build();
    let mut echo = table.add_service(Service::new(SERVICE_UUID));
    let readable = echo
        .add_characteristic(
            NOTIFY_UUID,
            &[CharacteristicProp::Read, CharacteristicProp::Notify],
            Value::new(),
            &mut value_storage,
        )
        .read_permission(PermissionLevel::EncryptionRequired)
        .cccd_permission(PermissionLevel::EncryptionRequired)
        .build();
    let writable = echo
        .add_characteristic(
            WRITE_UUID,
            &[
                CharacteristicProp::Write,
                CharacteristicProp::WriteWithoutResponse,
            ],
            Value::new(),
            &mut write_storage,
        )
        .write_permission(PermissionLevel::EncryptionRequired)
        .build();
    echo.build();
    diag::event(0x15, 0);
    let server = AttributeServer::<NoopRawMutex, DefaultPacketPool, ATTRIBUTE_COUNT, 1>::new(table);
    diag::event(0x16, 0);

    let app = async {
        let mut parameters = AdvertisementParameters::default();
        parameters.interval_min = Duration::from_millis(ADV_INTERVAL_MS);
        parameters.interval_max = Duration::from_millis(ADV_INTERVAL_MS);
        parameters.own_addr_kind = Some(AddrKind::RANDOM);
        loop {
            let acceptor = match peripheral
                .advertise(
                    &parameters,
                    Advertisement::ConnectableScannableUndirected {
                        adv_data: ADV_DATA,
                        scan_data: SCAN_DATA,
                    },
                )
                .await
            {
                Ok(acceptor) => acceptor,
                Err(_) => return 2,
            };
            diag::event(0x18, 0);
            let Ok(connection) = acceptor.accept().await else {
                return 3;
            };
            diag::event(0x19, 0);
            // 绑定（RAM-only）要求连接可绑；失败则不进入 GATT 循环。
            if connection.set_bondable(true).is_err() {
                return 7;
            }
            let Ok(connection) = connection.with_attribute_server(&server) else {
                return 4;
            };
            loop {
                match connection.next().await {
                    GattConnectionEvent::Disconnected { .. } => break,
                    GattConnectionEvent::PairingComplete { bond, .. } => {
                        // bond=None 表示未绑定（Just Works 无绑定标志）；mode 只做诊断。
                        let mode = bond.map_or(0, |key| {
                            if key.ediv == 0 && key.rand == [0; 8] {
                                1
                            } else {
                                2
                            }
                        });
                        diag::event(0x50, mode);
                    }
                    GattConnectionEvent::PairingFailed(error) => {
                        let reason = match error {
                            trouble_host::Error::Security(reason) => u32::from(u8::from(reason)),
                            _ => 0x100,
                        };
                        diag::event(0x51, reason);
                    }
                    GattConnectionEvent::Encrypted { bond, .. } => {
                        diag::event(0x52, u32::from(bond.is_some()));
                    }
                    GattConnectionEvent::BondLost => diag::event(0x53, 0),
                    GattConnectionEvent::ConnectionParamsUpdated { supervision_timeout, .. } => {
                        diag::event(0x55, supervision_timeout.as_millis() as u32);
                    }
                    GattConnectionEvent::Gatt { event } => {
                        let written = match &event {
                            GattEvent::Write(write) if write.handle() == writable.handle => {
                                write.value(&writable).ok()
                            }
                            _ => None,
                        };
                        let Ok(reply) = event.accept() else {
                            return 5;
                        };
                        reply.send().await;
                        if let Some(written) = written {
                            // The stored bytes are readable even while the CCCD is disabled.
                            if readable.notify(&connection, &written, true).await.is_err()
                                && connection.raw().is_connected()
                            {
                                return 6;
                            }
                        }
                    }
                    _ => {}
                }
            }
        }
    };

    diag::event(0x17, 0);
    // 两个 future 都原地 pin：连接栈余量按实测（3.3 KiB）留出。
    let mut tasks = core::pin::pin!(runner.run());
    let mut app = core::pin::pin!(app);
    match select(tasks.as_mut(), app.as_mut()).await {
        Either::First(_) => 1,
        Either::Second(stage) => stage,
    }
}

#[inline(never)]
fn run_host(
    radio: &mut Ch583Radio,
    soft: &mut SoftRunner,
    clock: &Ch583Clock,
    generated: &mut generated::Generated,
    idle: Option<&mut IdleTask<'_>>,
) -> Result<(), RunError> {
    let controller = wchble::hci::new();
    let app = core::pin::pin!(host_run(controller, ADDRESS));
    let mut pump = HostPump {
        clock,
        app,
        failure: None,
        idle_until: None,
        stats: [0; 64],
    };
    diag::event(0x02, 0);
    writeln!(generated.ble_console, "{} ready\\r", DEVICE_NAME).unwrap();
    generated.ble_console.blocking_flush().unwrap();
    run(radio, soft, &mut pump, generated, idle)
}

/// 初始化外设、板端熵源和 BLE。
pub fn start() -> ! {
    start_inner(None)
}

/// 在已建立连接且本轮 Host 工作结束后，用射频空闲窗执行短任务。
/// 调用时至少剩 5 ms。任务必须在 4 ms 内返回，并使用已初始化的外设。
#[allow(dead_code)]
pub fn start_with_idle(task: &mut IdleTask<'_>) -> ! {
    start_inner(Some(task))
}

fn start_inner(idle: Option<&mut IdleTask<'_>>) -> ! {
    let (bootstrap, mut peripherals) = board::init_with_rcc(clock::config());
    diag::init();
    paint_stack();
    let seed = entropy::collect(&bootstrap, peripherals.ADC.reborrow());
    let mut generated = generated::init(peripherals);
    let result = (|| {
        let seed = seed.map_err(RunError::Entropy)?;
        diag::event(0x60, 0);
        let soft = init_soft();
        if !seed_entropy(soft, &seed) {
            return Err(RunError::SeedRejected);
        }
        drop(seed);
        diag::event(0x61, 0);
        diag::event(0x01, core::mem::size_of::<SoftRunner>() as u32);
        let mut radio = new_radio_with_dma(&mut SCRATCH.init(DmaBuf::zeroed()).0)?;
        radio.init(&bootstrap)?;
        let clock = radio.start_link_clock(&bootstrap)?;
        soft.set_random_addr(ADDRESS);
        soft.set_le_features(FEATURES);
        run_host(&mut radio, soft, &clock, &mut generated, idle)
    })();
    // SAFETY: the host future has returned and no ECDH job can be active on the CPU.
    unsafe { trouble_ecdh_sched_reset() };
    let serial = &mut generated.ble_console;
    match result {
        Ok(()) => writeln!(serial, "GATT stopped\\r").unwrap(),
        Err(RunError::Radio(error)) => writeln!(serial, "RF failure: {error:?}\\r").unwrap(),
        Err(RunError::Host(stage)) => writeln!(serial, "Host failure: {stage}\\r").unwrap(),
        Err(RunError::Entropy(error)) => {
            writeln!(serial, "BLE disabled: board entropy {error:?}\\r").unwrap()
        }
        Err(RunError::SeedRejected) => {
            writeln!(serial, "BLE disabled: entropy seed rejected\\r").unwrap()
        }
    }
    serial.blocking_flush().unwrap();
    loop {
        core::hint::spin_loop();
    }
}
`

// 板级初始化：UART1/PA9 控制台 + 80 MHz PLL + 外部 32.768 kHz（BLE 32K 低频域）。
// 与 reference/wchble-contrib/examples/ch582-rf-smoke/src/board.rs @ 88cca91 一致。
export const BLE_BOARD_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
use core::cell::Cell;

use ch5xx_hal as hal;
use hal::mode::Blocking;
use hal::pac;
use hal::peripherals::{PA9, UART1};
use hal::uart::{Config, UartTx};
use wchble::time::{ExtendingTicks, InstantUs, TickRate};

pub type Console = UartTx<'static, UART1, Blocking>;

pub struct BootstrapClock {
    ticks: Cell<ExtendingTicks>,
    rate: TickRate,
}

impl BootstrapClock {
    fn start() -> Self {
        Self {
            ticks: Cell::new(ExtendingTicks::new(pac::SYSTICK.cntl().read().cntl())),
            rate: TickRate::new(hal::delay::measured_sysclk().0).unwrap(),
        }
    }
}

impl InstantUs for BootstrapClock {
    fn now_us(&self) -> u32 {
        let mut ticks = self.ticks.get();
        let elapsed = ticks.sample(pac::SYSTICK.cntl().read().cntl());
        self.ticks.set(ticks);
        self.rate.micros(elapsed)
    }

    fn delay_us(&self, us: u32) {
        let start = self.now_us();
        while self.now_us().wrapping_sub(start) < us {
            core::hint::spin_loop();
        }
    }
}

fn with_safe_access(f: impl FnOnce()) {
    critical_section::with(|_| {
        let sig = pac::SYSTEM_CONTROL.safe_access_sig();
        unsafe { core::arch::asm!("fence.i") };
        sig.write(|w| w.set_safe_access_sig(0x57));
        sig.write(|w| w.set_safe_access_sig(0xa8));
        unsafe { core::arch::asm!("fence.i") };
        f();
        sig.write(|w| w.set_safe_access_sig(0));
        unsafe { core::arch::asm!("fence.i") };
    });
}

pub fn console(uart: hal::Peri<'static, UART1>, pin: hal::Peri<'static, PA9>) -> Console {
    UartTx::new_blocking::<0>(uart, pin, Config::new(115_200)).unwrap()
}

/// 板级初始化后把 HAL 外设交给生成区，BLE 与普通外设共享一次初始化。
pub fn init_with_rcc(rcc: hal::rcc::Config) -> (BootstrapClock, hal::Peripherals) {
    let p = hal::init(hal::Config { rcc });
    let clock = BootstrapClock::start();

    with_safe_access(|| pac::SYS.ck32k_config().modify(|w| w.set_clk_xt32k_pon(true)));
    clock.delay_us(25_000);
    with_safe_access(|| pac::SYS.ck32k_config().modify(|w| w.set_clk_osc32k_xt(true)));
    clock.delay_us(1_000);

    (clock, p)
}
`

// 调试环：不依赖 UART，OpenOCD 可读；同时记录栈峰值供验收。
export const BLE_DIAG_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
//! Debugger-readable progress without UART output.

use core::ptr::{addr_of, addr_of_mut};

const WORDS_PER_RECORD: usize = 3;
const RECORDS: usize = 24;
const HEADER_WORDS: usize = 7;

/// Header: magic, write count, last phase, minimum SP, poll starts,
/// poll returns, maximum poll time in µs. The remaining words form a ring
/// of (event, SP, value) records. Read after halting the CPU.
#[no_mangle]
static mut CH582_BLE_DIAG: [u32; HEADER_WORDS + WORDS_PER_RECORD * RECORDS] =
    [0; HEADER_WORDS + WORDS_PER_RECORD * RECORDS];

fn read(index: usize) -> u32 {
    unsafe {
        addr_of!(CH582_BLE_DIAG)
            .cast::<u32>()
            .add(index)
            .read_volatile()
    }
}

fn write(index: usize, value: u32) {
    unsafe {
        addr_of_mut!(CH582_BLE_DIAG)
            .cast::<u32>()
            .add(index)
            .write_volatile(value)
    }
}

pub fn stack_pointer() -> u32 {
    let sp;
    unsafe { core::arch::asm!("mv {}, sp", out(reg) sp, options(nomem, nostack)) };
    sp
}

pub fn init() {
    write(0, 0x4741_5454);
    write(3, stack_pointer());
}

pub fn event(event: u32, value: u32) {
    let count = read(1);
    let base = HEADER_WORDS + (count as usize % RECORDS) * WORDS_PER_RECORD;
    let sp = stack_pointer();
    write(base, event);
    write(base + 1, sp);
    write(base + 2, value);
    write(2, event);
    write(3, read(3).min(sp));
    write(1, count.wrapping_add(1));
}

pub fn poll_start() {
    write(4, read(4).wrapping_add(1));
}

pub fn poll_end(elapsed_us: u32) {
    write(5, read(5).wrapping_add(1));
    write(6, read(6).max(elapsed_us));
}

/// Stack high-water mark measured against the painted region.
pub fn stack_peak() -> u32 {
    let _ = read(3);
    read(3)
}
`
