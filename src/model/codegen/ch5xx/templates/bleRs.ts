// M19 19.4：wchble + Trouble 单连接 Peripheral 生成模板（CH582M + ch5xx-hal）。
// 内容以已验收示例 reference/wchble-contrib/examples/ch582-trouble-gatt @ 88cca91 为基准，
// 只把设备名、静态随机地址、广播数据、GATT UUID16、广播间隔与 MTU 参数化。
// 生成区每次导出整体重写；src/main.rs 仍是用户区。
export const BLE_RS_TPL = `// 由 ch32-rs-CubeMX 生成 —— 重新导出会覆盖本文件
// wchble（RF/LL/软 HCI）+ Trouble Host（GAP/L2CAP/ATT/GATT）单连接 Peripheral。
// 参考基线：wchble 88cca91（含 100f6dd 的 HCI credit 修复）。
use core::fmt::Write;
use core::future::Future;
use core::pin::Pin;
use core::task::{Context, Poll, Waker};

use embassy_futures::select::{select, Either};
use embassy_sync::blocking_mutex::raw::NoopRawMutex;
use embassy_time::Duration;
use embassy_time_driver::Driver;
use heapless::Vec;
use portable_atomic::{AtomicU64, Ordering};
use static_cell::StaticCell;
use trouble_host::prelude::*;

use wchble::crypto::{AesEngine, AesEngineError};
use wchble::hci::connection::RadioRequest;
use wchble::hci::link::{AesFromKey, LinkExtras, RunnerHost};
use wchble::hci::SoftRunner;
use wchble::ll::conn::ConnectParams;
use wchble::ll::link::{self, Control, RxResult, Session, X1Snapshot};
use wchble::rf::family::ch583::{Ch583Clock, Ch583Radio};
use wchble::rf::txrx::{DmaBuf, MAX_PDU, RX_DMA_MIN};
use wchble::rf::{new_radio_with_dma, LinkRadio, Radio};
use wchble::time::InstantUs;

use crate::generated::{self, board, clock, diag};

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

/// 特征值容量（heap-less 存储，长度由 ATT MTU 决定）。
type Value = Vec<u8, VALUE_MAX>;

const FEATURES: [u8; 8] = [0; 8];
const HOST_GUARD_US: u32 = 2_000;
// Longer than the maximum 4 s connection interval. Renewed on every step.
const STEP_LIMIT_US: u32 = 5_000_000;
static SCRATCH: StaticCell<DmaBuf<RX_DMA_MIN>> = StaticCell::new();
static SOFT: StaticCell<SoftRunner> = StaticCell::new();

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

struct NoEncryption;

impl AesFromKey for NoEncryption {
    fn from_key(_: &[u8; 16]) -> Self {
        Self
    }
}

impl AesEngine for NoEncryption {
    fn encrypt_block(&mut self, _: &mut [u8; 16]) -> Result<(), AesEngineError> {
        Err(AesEngineError::Timeout)
    }
}

#[derive(Debug)]
enum RunError {
    Radio(wchble::Error),
    Host(u8),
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
    fn poll(&mut self, soft: &mut SoftRunner, until: u32) {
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
        let mut context = Context::from_waker(Waker::noop());
        if let Poll::Ready(stage) = self.app.as_mut().poll(&mut context) {
            diag::event(0x31, u32::from(stage));
            self.failure = Some(stage);
        }
        diag::poll_end(self.clock.now_us().wrapping_sub(started));
    }
}

impl LinkExtras for &mut HostPump<'_> {
    type Aes = NoEncryption;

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
    serial: &mut board::Console,
) -> Result<(), RunError> {
    let clock = pump.clock;
    let mut rx = DmaBuf::zeroed();
    let mut tx = DmaBuf::zeroed();
    let mut next_adv = clock.now_us();
    diag::event(0x30, 0);
    loop {
        let now = clock.now_us();
        if let Some(stage) = pump.failure {
            return Err(RunError::Host(stage));
        }

        if let Some(RadioRequest::Reset) = soft.bridge.take_radio_request() {
            if !radio.stop(clock) {
                return Err(wchble::Error::Busy.into());
            }
            soft.bridge.reset_finished();
            soft.reset_radio_stopped();
        }
        let adv = soft.ll.adv;
        if !adv.enabled {
            next_adv = now;
            pump.poll(soft, now.wrapping_add(3_000));
            continue;
        }
        if !reached(now, next_adv) {
            pump.poll(soft, next_adv);
            continue;
        }
        next_adv = now.wrapping_add(adv.interval_us());
        if let Some((params, end)) = advertise(radio, soft, pump, &mut rx)? {
            let reason = connected(radio, soft, pump, &mut rx, &mut tx, params, end)?;
            writeln!(
                serial,
                "disconnect={reason:#04x} tx_late={} stack={}\\r",
                pump.stats[19],
                stack_used()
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
    session: &mut Session<NoEncryption>,
    pump: &mut HostPump<'_>,
    soft: &mut SoftRunner,
    radio: &mut Ch583Radio,
    rx: &mut DmaBuf<RX_DMA_MIN>,
    tx: &mut DmaBuf<MAX_PDU>,
) -> Control {
    let clock = pump.clock;
    let finish = clock.now_us().wrapping_add(STEP_LIMIT_US);
    link::step(
        session,
        &mut RunnerHost::new(soft, pump),
        radio,
        clock,
        rx,
        tx,
        finish,
    )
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
) -> Result<u8, RunError> {
    pump.stats = [0; 64];
    let clock = pump.clock;
    diag::event(0x41, u32::from(params.timeout));
    let mut session = Session::new(params, false, end, clock.now_us(), [0; 12], FEATURES);
    loop {
        let result = step_connection(&mut session, pump, soft, radio, rx, tx);
        if let Some(until) = pump.idle_until.take() {
            pump.poll(soft, until);
        }
        if let Some(stage) = pump.failure {
            return Err(RunError::Host(stage));
        }
        match result {
            Control::Continue => {}
            Control::Closed(reason) => {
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
            Control::Reset => return Ok(0),
            Control::Finish | Control::StopTimeout => return Err(wchble::Error::Busy.into()),
        }
    }
}

/// GATT 服务端：GAP(0x1800) + GATT(0x1801) + 工程配置的服务与两个特征。
async fn host_run(controller: wchble::hci::SoftController, address: [u8; 6]) -> u8 {
    diag::event(0x10, 0);
    let mut resources: HostResources<DefaultPacketPool, 1, 2, 1, 1> = HostResources::new();
    diag::event(0x11, 0);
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
            let Ok(connection) = connection.with_attribute_server(&server) else {
                return 4;
            };
            loop {
                match connection.next().await {
                    GattConnectionEvent::Disconnected { .. } => break,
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
    match select(runner.run(), app).await {
        Either::First(_) => 1,
        Either::Second(stage) => stage,
    }
}

#[inline(never)]
fn run_host(
    radio: &mut Ch583Radio,
    soft: &mut SoftRunner,
    clock: &Ch583Clock,
    serial: &mut board::Console,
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
    writeln!(serial, "<%- name %> ready\\r").unwrap();
    serial.blocking_flush().unwrap();
    // ATT MTU 由 Trouble 的 packet pool 决定（项目 .cargo/config.toml 的 TROUBLE_HOST_*）。
    let _ = MTU;
    run(radio, soft, &mut pump, serial)
}

/// 生成入口：板级初始化（80 MHz + 外部 32.768 kHz）+ 射频/链路 + Host。
pub fn start() -> ! {
    let (bootstrap, peripherals) = board::init_with_rcc(clock::config());
    let mut generated = generated::init(peripherals);
    let serial = &mut generated.ble_console;
    diag::init();
    paint_stack();
    let result = (|| {
        let mut radio = new_radio_with_dma(&mut SCRATCH.init(DmaBuf::zeroed()).0)?;
        radio.init(&bootstrap)?;
        let clock = radio.start_link_clock(&bootstrap)?;
        let soft = init_soft();
        diag::event(0x01, core::mem::size_of::<SoftRunner>() as u32);
        soft.set_random_addr(ADDRESS);
        soft.set_le_features(FEATURES);
        run_host(&mut radio, soft, &clock, serial)
    })();
    match result {
        Ok(()) => writeln!(serial, "GATT stopped\\r").unwrap(),
        Err(RunError::Radio(error)) => writeln!(serial, "RF failure: {error:?}\\r").unwrap(),
        Err(RunError::Host(stage)) => writeln!(serial, "Host failure: {stage}\\r").unwrap(),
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
