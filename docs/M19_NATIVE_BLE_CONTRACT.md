# M19 CH582M BLE 外设正式接入契约

更新于 2026-11-29。M19 从 CubeMX 的交付结果验收：用户在 **Peripherals → BLE** 启用和配置外设，保存工程，预览和导出 Rust，再在 CH582M 上运行生成的固件。新增 BLE 外设接入以 `wchble` Controller 与 Trouble Host 为实现路径，使用现有生成流程和配置模型。CH582M BLE 只走 `wchble` + Trouble Host，导出物不含 WCH 预编译二进制，`wchble` 后端已接通导出。

## 1. 当前基线与剩余距离

| 层次 | 已有证据 | 剩余缺口 |
|---|---|---|
| CubeMX 产品 | Wireless → BLE 工作区及 `wchble` 导出已接通。ZIP、目录和 CLI 生成工程在独立路径构建，浏览器产物已在 CH582M 上验收 GATT。 | 19.5 评估配对、跨端兼容、混合负载和默认切换。 |
| CH582M 自研归档 | `ble-native` 曾验证双向射频、1800.03 s 空闲连接及 ATT MTU 64 的读写和通知。LE Legacy Pairing 与 LE Secure Connections 各有原型实机记录。 | `ble-native/` 已退役，历史实现、许可和实机记录供查阅。验收运行 `wchble` 示例与其宿主工具。 |
| `wchble` | CH582M 1M 轮询 RF 已提交 [上游 PR #34](https://github.com/ch32-rs/wchble/pull/34)。本地 `ch582-m19-main` 分支已通过 CH582M 30 分钟空闲 ACL、监督恢复和 Trouble GATT。 | PR #34 等待上游合并。CH583M 实机能力单独验证。 |

> 19.0–19.4 已完成本地交付验收。CubeMX 的 CH582M 可选后端通过浏览器导出、独立构建和实机复测。默认切换按 19.5 的安全、兼容和 RAM 证据决定。

自研 D1–D9 的实现、许可及历史证据见 [CH582 原生 BLE 基线](m19-native-ble-baseline.md)。M18 关于全栈重写和厂商二进制分发的评估见 [M18 spike](m18-cleanroom-spike.md)。PR #34 的范围是基于公开 iSLER 的 RF 实现及示例，保留第三方 MIT 通知。

## 2. 交付范围与兼容契约

- **首版外设入口**覆盖 CH582M，复用已有配置字段，新增生成路径接入 `wchble`。外设列表、工作区、Project Settings 与代码预览读取同一份 `features.ble`、`BleConfig`。启用和停用 BLE 要刷新工程状态、冲突和代码预览。
- **器件能力来自数据**。BLE 作为无 AF 分配的片上外设，CH582M 数据描述实例、可用后端及资源。`ANT`、32 MHz HSE 和 LSE 晶振按固定用途处理。BLEL、BLEB、LLE TMR 和 DMA scratch 按所选后端实际占用报告，避免用户重复配置或禁用必需资源。构建判据覆盖 32K 源、时钟冲突、MAC 地址类型、UTF-8 广播长度和 UUID 约束。
- **无 blob 首版**为 CH582M、系统时钟 80 MHz、外部 32.768 kHz、LE 1M legacy、单连接 Peripheral、生成的 GATT 示例服务。用 `ch5xx-hal` 初始化板级资源，`wchble` 负责 RF／LL／软 HCI，Trouble Host 负责 GAP／L2CAP／ATT／GATT／SMP。`backends` 数据只声明 `wchble`（`exportable:true`）；Broadcaster、Observer 仍保留在配置模型与校验中，待 wchble 覆盖后再开放导出。
- **生成接口和版本**。复用现有 BLE 参数计划和生成流程，为 `wchble` 路径生成运行时与服务适配。首次导出包含启动接线。重复导出更新 `src/generated/**`，保留用户的 `src/main.rs`。`BleConfig` 如新增后端选择字段，缺省解析为当前行为。
- **依赖可复现**。锁定经实测的 `wchble`、Trouble、HAL 与 metapac 修订。产品导出在干净路径按同一依赖清单构建。预览可以固定到 PR 或 fork 的已验证提交，正式默认发布使用已合入上游的修订或项目明确维护的固定版本。现有兼容路径继续单独验证；无 blob ELF 以依赖图、链接映射和符号检查证明其依赖边界。

## 3. 执行顺序与退出门禁

| 里程碑 | 交付与责任范围 | 退出门禁 |
|---|---|---|
| **19.0 射频贡献** | 已提交 [wchble #34](https://github.com/ch32-rs/wchble/pull/34)。提交含三点调谐、轮询 DMA、停止确认、校准超时及可复现 smoke。 | ✅ 留存最终 ELF 哈希、UART、独立 BlueZ 发现与逐信道 RX，PR 等待上游合并。硬件异常路径与逐信道 TX 时间继续单列。 |
| **19.1 CubeMX 外设入口** | 在设备数据声明 BLE 实例和兼容路径。接入 Peripherals 列表、启用/停用、单实例工作区、状态、冲突和预览。复用设置页现有字段，与 19.4 的 `wchble` 生成链联调。 | ✅ CH582M 新旧工程往返，入口按器件能力显示，停用后的导出移除 BLE。用浏览器 ZIP 构建并烧录 CH582M，BlueZ 验证生成的服务发现、读写、通知与重连。 |
| **19.2 CH582M 连接控制器** | 将现有 2 MHz LLE 计数、TMR0/1 时基、TMR2 截止、RX 捕获和 BLEL 接入 `LinkRadio` 与单连接引擎。以 1250 个计数表达 625 µs，保持半微秒时间戳分辨率及跨回绕计算。 | ✅ 1800.06 s 空闲 ACL PASS（late 4.8%、retry 53.5% 记录）；silence-test 注入 `closed=0x08` 后重连 10.01 s PASS（2026-11-26） |
| **19.3 上层服务与资源** | 将单连接控制器接软 HCI 与 Trouble Host，确定可构建的板级运行配置及 GATT 服务接口。 | ✅ CH582M 示例的 BlueZ GATT 判据连续两轮通过。实测静态 SRAM 14,548 B，栈峰值 17,136 B，余量 1,084 B（2026-11-26）。 |
| **19.4 无 blob 外设后端可用** | 加入可选后端、数据驱动能力校验、相应 UI 说明、生成模板、依赖打包及验证矩阵。生成物覆盖本地配置声明的地址、广播间隔、设备名和服务 UUID。 | ✅ Web ZIP、目录和 CLI 在独立路径构建。最终浏览器产物通过 CH582M GATT、1800.23 s 空闲 ACL、监督超时和重连，ELF 确认无 WCH BLE 库。旧 `cube.json`、BLE 关闭及非 BLE 芯片回归通过。 |
| **19.5 CH582M BLE 默认配置评估** | 在 CubeMX 生成的 `wchble` + Trouble Host 固件上验证 LE Legacy Pairing 与 LE Secure Connections 两种标准配对方式，以及加密 GATT、RAM 绑定和重连。核实板端随机来源、运行时延迟、内存余量及端侧兼容性。默认配置评估面向具备 BLE 能力的 CH582M 新建工程。 | 至少 BlueZ 与一台移动端通过核心连接和 GATT 行为。明文访问受保护特征失败，配对和绑定重连成功，掉电行为符合 RAM 绑定声明。复跑混合外设负载、较长连接和重连。 |

主线顺序为 19.2 → 19.3 → 19.1 与 19.4 联合验收。主动扫描、Central、多连接、2M/Coded、无外部 32K 晶振的运行、扩展广播、RF 温补／DTM及其他芯片按各自验证情况排期。

### 19.1 进展（2026-11-26）

- 已完成：`data/devices/ch582m/peripherals.json` 的 `ble` 能力声明（instance / roles / backends / interrupts / timers / requires）；Peripherals 列表新增 **Wireless → BLE**（数据驱动，无 BLE 声明的芯片不显示）；新 `BleWorkspaceView` 复用 `features.ble` / `BleConfig`，覆盖角色、设备名、广播间隔、32K、MAC、UUID、后端与资源展示，并支持 Enable/Deactivate；Project Settings 的 BLE 节可见性改为数据驱动；冲突规则新增 `BLE_ROLE_UNSUPPORTED` / `BLE_IRQ_DISABLED` / `BLE_CLOCK_UNSUPPORTED`；`validate-device-data` 校验 ble 节 schema。
- 浏览器实测 CH582M 的 BLE 启用状态、GAP 与后端资源表单，以及跳转 Project Settings 的入口。BLE 复用其他外设的工作区页头，返回列表和在新标签页打开文档的行为均已验证。
- 已完成 19.4 导出接线并在浏览器复验：Peripherals → Wireless/BLE 启用后可保存并重开（设备名跨刷新保持）、代码预览含 `src/generated/ble.rs`、ZIP 导出 453 个文件（含 `vendor/wchble`、`vendor/trouble-host`、`vendor/host-macros`）且不含任何 WCH BLE 二进制。
- 修复两个表单缺陷：`el-input` 只给 `:model-value` 时每次按键被 prop 重置（UUID/MAC 无法输入）；提交时机由 `@change` 改为 `@blur`（Element Plus 下 change 不触发）。

### 19.2/19.3 进展（2026-11-26）

- **19.2 PASS（CH582M + AX210 + BlueZ 5.88）**：wchble 本地分支 `ch582-m19-main` 的预置 TX（e06ffce）后，宿主空闲 ACL **1800.06 s**；板端 events=41445 / rx=33454 / late=1528（4.8%）/ retry=17140（53.5%）/ err=0；宿主退出后板端按监督超时 `closed=0x08`（1802.9 s）。
- **监督注入 PASS**：WCH-Link 的 `halt` 不可靠，改用一次性 `silence-test` 固件（36ed8a8）：首次连接静默 6 s（>4 s 监督超时）→ 板端 `closed=0x08`（8.08 s）→ 重新广播 → 第二次连接保持 **10.01 s**。
- **19.3 PASS（CH582M + AX210 + BlueZ 5.88）**。本地 `wchble` 提交 `88cca91` 的 `examples/ch582-trouble-gatt` 校验烧录后连续两轮通过 MTU 64、FFE0/FFE1/FFE2 及 CCCD 发现、61 B Write Request 和 13 B Write Command 的逐字节回读与通知、取消订阅后的静默、重连后 CCCD 归零。
- 栈越界曾覆盖静态区并触发 Channel 借用 panic。控制器初始化与 Host future 拆开后，RAM 记录确认 Trouble 属性表和轮询启动完成。实测候选使用 80 MHz、LSE 和精简 HCI 队列，加密代码放在 Flash，收发辅助函数放在 SRAM。LL 借用待发 PDU 以减少应答路径的复制。独立修复 `100f6dd` 在当前应答迟发时仍归还已被对端 ACK 的上一包 HCI credit。
- 最终 ELF 的 SHA-256 是 `72ba9921b3977297dbbaeaf32e4c07735b7874172ef2c663c51aab9255f8958e`。32 KiB SRAM 中静态区（含对齐）占 14,548 B，栈涂色观察到峰值 17,136 B，剩余 1,084 B。生成的服务在 19.4 最终导出镜像中复测。
- 19.2 的重传率约 53.5%，迟发率约 4.8%。19.3 的功能验收仍记录到迟发。实际吞吐与混合外设负载纳入后续评估。

### 19.4 进展（2026-11-26）

- **归档裁决（2026-11-26，用户）**：shim（WCH blob）与 CH58x BLE 生成路径即使实机跑通也无价值，全部归档到 `archive/m18-ble-shim/`；BLE 生成后端只保留 `wchble`。
- `peripherals.json` 的 `ble.backends` 仅声明 `wchble`（`exportable: true`）。
- 生成：`codegen/ch5xx/ble.ts` + `templates/bleRs.ts` 按 `BleConfig` 生成 `src/generated/ble.rs`（Trouble GATT 服务端 + wchble 链路/HCI 泵）、`board.rs`（UART1 控制台 + 80 MHz PLL + 外部 32.768 kHz 上电）、`diag.rs`（调试环 + 栈峰值记录）。设备名、静态随机地址、广播数据、UUID16、广播间隔与 MTU 全部参数化；`src/main.rs` 仍为用户区（首次导出写入 `generated::ble::start()`）。
- 依赖：`npm run vendor:ble` 生成 `public/vendor/{wchble,trouble-host}.zip`（wchble 88cca91 源码 + 原样清单；trouble host@3aa6fd2 + host-macros + build.rs）。浏览器 ZIP、目录导出与 `verify:build` CLI 使用同一份 zip 字节。
- **判据（CLI 生成物）**：`npm run verify:build -- --chip CH582M --ble --ble-name cube-ble-582 --ble-mac C2:11:22:33:44:55 --ble-service 0x1234 --ble-notify 0x1235 --ble-write 0x1236` 在干净路径（/tmp）构建通过。ELF sha256 `9cc060e79963ed9aab99cbd4edac18bd0c37690f03dc53bda98303f7537a8c9c`；静态 SRAM 14,884 B（`.highcode` 6,068 + `.data` 12 + `.bss` 8,804），栈可用 17,884 B，diag 环实测最小 SP `0x200047d0`（峰值 14,384 B，余量约 3.5 KiB），单次 Host poll 最大 2,934 µs；符号表中无 `LIBCH58xBLE`/`ch5xx_ble`/`tmos`。
- **实机（生成固件）**：烧录并校验后，以非默认设备名 `cube-ble-582`、地址 `C2:11:22:33:44:55`、服务 0x1234/notify 0x1235/write 0x1236 通过：MTU 64；61 B Write Request + 通知 + 逐字节回读；13 B Write Command + 通知 + 逐字节回读；取消订阅后静默；重连后 CCCD 归零。
- **浏览器**：启用 BLE、保存后刷新重开（设备名与 UUID 均保留）、代码预览（14 个文件，Cargo.toml 含 vendor/wchble 依赖）、ZIP 导出 453 文件（`vendor/ch5xx-hal`、`ch5xx-data`、`wchble`、`trouble-host`、`host-macros`）并解压到 /tmp 构建通过（sha256 `fa3a66ea85648b198a0f31381832adce45a274c8a377c53b84587f5414baa257`）。BLE 关闭导出：CLI 15 文件、浏览器 ZIP 337 文件，均无 ble.rs/board.rs/diag.rs 与 wchble 依赖，CLI 产物构建通过。
- **拒绝路径**：`clock32k=lsi` → `BLE_CLOCK_UNSUPPORTED`；legacy ch58x-hal + BLE → `BLE_BACKEND_UNSUPPORTED`；broadcaster/observer → `BLE_ROLE_UNSUPPORTED`。
- **19.2 判据复跑（生成固件）**：CLI 生成物（sha256 `9cc060e7…`，设备名 `cube-ble-582`、地址 `C2:11:22:33:44:55`）烧录后空闲 ACL **1800.18 s**（ATT 读取成功），宿主退出时板端 `disconnect=0x08`（监督超时）。监督恢复仍沿用 19.2 的 bench 固件证据（同一链路引擎；生成固件未内置静默注入）。
- **浏览器产物实机**：把浏览器 ZIP 解压到 /tmp 构建（sha256 `a4b0781f…`）并烧录，以服务 0x1235/notify 0x1236/write 0xFFE2、地址 `C1:FF:EE:58:02:03` 再次通过全部 GATT 判据；调试环读回最小 SP `0x200047d0` → 栈峰值 14,384 B（可用 17,884 B，余量 3,500 B），Host poll 最大 2,935 µs。

### 19.4 最终导出镜像（2026-11-26）

- CubeMX 生成器 `37f5ff6`。CH582M 选用 80 MHz 系统时钟与外部 32.768 kHz 晶振。固定测试工程使用广播名 `QA-582-Cube`、静态随机地址 `C3:21:32:43:54:65`、UUID16 `A0F0/FFE1/FFE2` 和 100 ms 广播间隔。启动时使用时钟树生成的配方并调用统一的外设初始化，预检检查 UART1／PA9 占用。
- 浏览器下载的 ZIP 以 Rust `1.102.0-nightly (5f4effd57)` 在独立路径离线构建。ZIP SHA-256 为 `fd72d819ad270ade82b1b841c4df97e9d0096012566ed781c4cbc91593d3e705`，实际写入并校验通过的 ELF SHA-256 为 `2eb696934f1a2fc0dd5d0c106f725e89979e0fc0458a9fb67414123d3b17414c`。依赖树为内嵌 `wchble`、Trouble 与 ch5xx-hal，ELF 符号检查未发现 WCH BLE 库。
- 浏览器目录导出通过 Chromium 沙盒文件系统实际写入 454 个文件，并在干净目录离线编译。启动、BLE、时钟源码及 Cargo 清单与 ZIP 逐字节一致。切换 BLE 的目录导出先检查已有入口，迁移后更新生成区与 `cube.json`。同源 CLI BLE 构建 1/1，默认非 BLE 构建矩阵 6/6，项目测试 1,564 项通过。
- CH582M＋AX210／BlueZ 5.88 独立发现该地址与设备名。MTU 64、服务、特征、CCCD 发现，61 B Write Request、13 B Write Command 的逐字节回读和通知，取消订阅及重连复位均通过。
- 同一实机镜像维持空闲 LE ACL **1800.23 s**，长测前后从同一连接读取 ATT，结果一致。宿主退出后板端报告 `disconnect=0x08`，随后重新广播。重连成功并重新发现服务、读取 ATT、确认 CCCD 已清零。长测断连时板端记录 `tx_late=19397`。
- 静态 SRAM 占 14,884 B，栈可用 17,884 B。使用链接器边界读取栈涂色，整轮峰值 **16,368 B**，实测余量 **1,516 B**。OpenOCD 独立读回的最低采样 SP 为 `0x20004760`，单次 Host poll 最大 **2,937 µs**。
- 验收结束后回写测试板原有的 448 KiB Flash 备份，OpenOCD 校验通过并复位测试板。

### 19.5 验收进展（2026-11-27）

- 旧 `cube.json` 导入会保留 BLE 参数，另存时去掉归档的 `shim` 后端值。目录导出检测旧 BLE 生成模块和启动入口，在重新启用或停用 BLE 时要求先迁移必要的 `src/main.rs` 调用。Chromium 目录导出实测拦截后入口、Cargo 清单与 `cube.json` 均逐字节保留。显式迁移并选择备份后覆盖时，`cube.json.bak` 与旧配置逐字节相同。
- 用 19.4 的浏览器导出工程构建独立 CH582M 试验固件。复用 `wchble` 的单连接 LL 加密与 Trouble 的 SMP，启用 LE Legacy Pairing 和 LE Secure Connections。包池从 68 B 增至 69 B，以容纳 65 B SMP 公钥命令和 4 B L2CAP 头。受保护的读、写及 CCCD 写入要求先建立加密连接。试验镜像从宿主取得随机种子，用独立的诊断路径采样板上温度 ADC。
- 初版在首次连接时越过静态区边界，OpenOCD 读到 `SP=0x2000362c`，链接器的 `_ebss=0x20003d14`。试验版将软 HCI 缓冲限制为 80 B，并原地固定应用和 Runner future，静态 SRAM 从 15,636 B 降至 12,708 B。BlueZ 随后能建立明文连接，读、写及 CCCD 写入均以 ATT `0x05` 拒绝。进入配对后仍观察到静态区被覆盖，继续压缩连接事件的缓冲。
- 将链路载荷上限降为 31 B 的对照镜像能广播。该轮两次连接尝试均失败，调试环未记录到 `CONNECT_IND`。恢复原链路上限并单独协商 LE Legacy Pairing 后，链路建立，Trouble 报告 `PairingFailed` 并随后触发 `0x08` 监督超时。该镜像结束明文连接时记录的栈峰值为 16,152 B，此时余量为 3,908 B。配对结束后调试环可完整读回，配对仍需定位 SMP 失败原因。
- 三轮分别取得 4,096 个温度 ADC 样本，最低位变化次数在 1,984–2,046 之间。该记录用于确认采样通路，还需验证熵质量及启动健康检查。
- 主仓库测试 1,566 项通过，CH582M BLE 导出构建通过。固定版本的 `wchble` 和 Trouble 分别通过 491 和 114 项宿主测试，其中 Trouble 开启 `legacy-pairing`。HCI 和链路缓冲试验在副本中完成。19.5 的配对成功、绑定重连、板端熵质量、混合负载和移动端仍待实机验证。
- 台架测试结束后恢复测试板原有 Flash，OpenOCD 校验通过并复位。

### 19.5 配对诊断（2026-11-27）

- 使用同一 CH582M 试验镜像做 BlueZ 5.88 对照。直接调用非交互 `bluetoothctl --agent NoInputNoOutput ... pair` 时，板端收到 SMP 失败码 `0x01`（Passkey Entry Failed）。在发起 `Pair` 的同一个 D-Bus 连接上先显式注册 `NoInputNoOutput` agent 后，板端进入 LL 加密活动状态，Trouble 收到 `Encrypted` 事件，随后在 420 ms 监督超时设置下断开。BlueZ 未报告 `Paired` 和 `Bonded`。[BlueZ 5.88 agent 自动注册条件](https://github.com/bluez/bluez/blob/5.88/client/main.c#L555-L570)
- 验收脚本使用 Linux 的 BlueZ D-Bus 和 Python PyGObject，对扫描到的单个台架地址注册 agent，分别检查 `Paired` 和 `Bonded`，并支持在配对前先建链以观察连接参数更新。多轮明文读、写和 CCCD 门禁复测通过。[verify-ble-pairing.py](../scripts/verify-ble-pairing.py)
- 请求 5 s 监督超时的对照镜像收到了连接参数更新确认。在 5 s 监督超时的直接配对复跑中，Trouble 收到 Pairing Request、Confirm 和 Random，随后排队发送 Encryption Information 与 Central Identification，最终仍以 `0x08` 掉线。
- `wchble` 原先在加密的最终 `LL_START_ENC_RSP` 入队时安排报告 `Encryption Change`。如果首次射频发送迟发，Host 可提前开始密钥分发。`wchble` 本地提交 `0bc7b92` 将事件推迟到响应首次发送成功。模拟射频复现旧行为，并验证修复后迟发不报告、重传成功报告一次。单连接配置 492 项、默认控制器配置 516 项宿主测试通过。[Bluetooth Core 加密启动过程](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core_v7.0/out/en/low-energy-controller/linklayer-ll--specification.html)
- 带该修复的生成试验镜像已校验烧录。最新一轮 Trouble 收到 Pairing Request 并排队发送 Pairing Response，随后触发 `0x08`，尚未进入加密启动。配对和绑定仍待板级复测。原有试验板 Flash 已回写、校验并复位。

### 19.5 发送与对端确认（2026-11-27）

- 在 HCI 取包、射频 TX_DONE 和对端 ACK 三处记录 SMP 操作码和计数。第一轮实机中，Pairing Response、Pairing Confirm、Pairing Random 各收到一次对端 ACK。第一条加密密钥分发包 Encryption Information（`0x06`）被 HCI 取走一次，射频报告 110 次 TX_DONE，ACK 为零。下一条 Central Identification（`0x07`）也被取走，但没有等到发送，最终断链原因为 `0x08`。
- 缩短 Encryption Information 分片的对照在明文 Pairing Response 阶段停住，射频报告 6 次 TX_DONE，ACK 为零。对照未到达加密密钥分发阶段，暂无法判断分片长度的影响。TX_DONE 只证明本地射频完成发送流程。对端 ACK 与 MIC 认证是独立步骤，台架记录无法区分接收时序、CRC 或对端认证状态。[Bluetooth Core LL Security §1](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core-54/out/en/low-energy-controller/low-energy-link-layer-security.html)
- `wchble` 本地提交 `691d09e` 把 PDU 的可确认状态推迟到射频发送成功，覆盖 Peripheral 和 Central。测试复现了首次发送迟发时过早归还 ACL credit，修复后实际重传才能产生该 credit。单连接配置 493 项、默认控制器配置 517 项宿主测试通过，CH582M Trouble 示例通过目标构建。此修复还需随安全候选复测实机配对。
- 两轮测试结束后均通过 `wlink` 回写 448 KiB 原始备份，并使用 OpenOCD 在目标芯片上校验和复位。

### 19.5 CH582M 射频时序与 Legacy 配对复测（2026-11-27）

- CH582／CH583 的接收完成路径需要等射频引擎停稳后才可读取 DMA。若 `RX_DONE` 跨多轮轮询保持置位，旧代码使用最后一次轮询的时钟值计算锚点和 T_IFS。`wchble` 本地提交 `37e6508` 保留首次观察到 `RX_DONE` 的时间戳，等待期间仍以当前时钟检查超时。回归测试覆盖重复轮询与微秒计数回绕。单连接配置 495 项、默认控制器配置 519 项宿主测试通过，CH582M Trouble 示例通过目标构建。
- CH582M＋AX210／BlueZ 5.88 用同时包含 `691d09e` 和 `37e6508` 的安全候选复测。三轮均收到明文 SMP Pairing Request，Trouble 均生成 Pairing Response。在控制器取走响应前，链路均以 `0x08` 结束。三轮初始监督时限均为 420 ms，HCI 接收了调参请求，板端没有收到更新完成事件。每轮记录 4 次迟发，RX_DONE 跨轮等待计数为零。明文 ATT 对照在服务发现阶段超时，尚未复现先前能进入加密密钥分发的条件。
- 连接接收完成后，切换到 TX 前原本还会请求一次停机。`wchble` 本地提交 `2e23f1c` 在硬件已 idle 且无 RX 缓冲正在使用时跳过重复停机，其余情况保留限时停机检查。单连接 495 项、默认控制器 519 项通过，CH582M Trouble 示例通过目标构建。
- 使用该改动的生成候选完成单轮 BlueZ LE Legacy Pairing，`Paired` 和 `Bonded` 均为 `yes`，Trouble 记录 `PairingComplete`。Encryption Information 和 Central Identification 各得到一次对端 ACK。明文读、写及 CCCD 写入均返回 ATT `0x05`。断开首个连接后直接用 RAM 中的绑定密钥重连，板端报告 `Encrypted` 且携带绑定，随后通过 MTU 64、CCCD 初值与订阅、61 B Write Request、13 B Write Command、逐字节通知与回读、取消订阅检查。
- 在相同射频候选上验证 LE Secure Connections。直接配对和先连接再配对均未完成。两轮调试环头均损坏，OpenOCD 最终在同一 Rust panic 循环读到 `PC=0x0001b4d8`。调试环中仍可识别的末尾记录显示 Trouble 准备发送本地公钥（SMP `0x0c`），随后发生 panic。两次 panic 记录均指向生成候选的 SMP 随机数入口所在源码行，尚需确认寄存器与内存状态。
- 独立试验镜像将 `p256`、`primeorder`、`crypto-bigint` 改为 `opt-level=3`，并在 ECDH 前后记录诊断环完整性。直接配对和先连接再配对均复现 SRAM 静态区损坏。ECDH 入口采样 SP 为 `0x200039f0`，距 `_ebss` 1,588 B。对实际烧录 ELF 的反汇编确认 `dh_key`、P-256 驱动和标量乘法三个嵌套栈帧合计占用 2,528 B，超过入口余量至少 940 B。调用前诊断环有效，返回时环头已损坏。随后两次均在 SMP 随机数入口的 `RefCell::borrow_mut()` 处 panic。
- Legacy 配对和 RAM 绑定重连的通过记录来自使用宿主随机种子的台架候选。默认配置评估仍待 Secure Connections、掉电后的绑定行为、板端熵质量、混合外设负载和移动端验证。
- 四轮烧录试验均已通过 `wlink` 回写 448 KiB 原始 Flash 备份，随后用 OpenOCD 校验并复位。

### 19.5 Secure Connections 与 RAM 绑定复测（2026-11-27）

- `wchble` 示例提交 `832fdbe` 与 CubeMX 生成模板提交 `7548eac` 将 Host 轮询移至控制器步进返回后。无内联边界使试验镜像的 `connected` 栈帧从 3,680 B 降至 2,768 B。仅拆栈的试验镜像完成了一次 Secure Connections 配对和绑定，但 ECDH 后仍观测到诊断环损坏，加密重连超时。
- 在同一安全候选中拆出会话初始化，并将 LL 在空中传输的载荷上限收至 80 B（含 MIC）。`connected` 栈帧降至 1,520 B，ECDH 入口可用栈从 1,588 B 增至 3,748 B。`wchble` 提交 `07b3647` 提供可选的 `small-ll-buffers`，DLE 宣告 76 B 并按协商上限分片，协议字段仍可接受对端的 251 B 能力值。
- 80 B 试验配置及可选特性版本各完成一轮 CH582M＋AX210／BlueZ 5.88 LE Secure Connections 配对与绑定。两轮初始链路监督时限均为 5 s。ECDH 前后诊断环完整。明文读、写及 CCCD 写入均以 ATT `0x05` 拒绝。用 RAM 中的绑定密钥重连后，通过 MTU 64、CCCD 初值与订阅、61 B Write Request、13 B Write Command、逐字节通知和回读、取消订阅。可选特性版本记录的栈峰值为 19,108 B，距可用边界余 416 B。
- 板端复位后，BlueZ 仍显示旧绑定为 `Bonded: yes`。同一对端尝试加密重连时，Trouble 拒绝旧 LTK 请求，板端报告 `0x06` 并断链，受保护 GATT 无法访问。实际掉电流程、板端熵、混合负载、移动端及短监督超时仍待验证。台架镜像的随机种子由宿主提供。
- `wchble` 单连接紧凑配置 495 项通过，默认控制器在启用和关闭 `small-ll-buffers` 时分别通过 519 项。CH582M Trouble 示例、CubeMX CH582M BLE 导出构建以及 CubeMX 1,566 项测试、lint、build、器件校验通过。
- 三轮烧录试验均已回写 448 KiB 原始 Flash 备份，并通过 OpenOCD 校验和复位。

### 19.5 监督时限与混合外设负载（2026-11-27）

- 使用新台架地址并关闭候选的连接参数更新请求，AX210／BlueZ 5.88 两次建立的链路间隔为 45 ms，监督时限均为 420 ms。直接配对和先连接再配对分别测得 P-256 ECDH 用时 805.047 ms 和 805.0465 ms。两路 2 MHz LLE 计数器结果一致。ECDH 前后诊断环有效，无 panic，两个连接均在控制器恢复调度后以 `0x08` 结束。短时限的明文对照通过受保护读、写及 CCCD 拦截。
- 换用另一个新台架地址并启用候选的连接参数更新请求。BlueZ 先连接再发起配对，板端记录初始监督时限为 420 ms，随后在接收 SMP 公钥 (`0x0c`) 前收到 5,000 ms 参数更新完成事件。ECDH 用时 806.352 ms，BlueZ 报告 `Paired: yes` 和 `Bonded: yes`。用 RAM 绑定重连后通过加密 MTU 64、61 B Write Request、13 B Write Command、CCCD、通知及回读。该结果对应 AX210／BlueZ 接受参数更新的场景。
- `wchble` 本地提交 `38223e5` 添加已建立连接的调度回归。模拟 Host 停留 805 ms，420 ms 配置以 `0x08` 结束且不重新武装 RX。5 s 配置跳过已错失的事件后恢复收发。单连接紧凑配置 496 项和默认控制器 520 项通过。
- 5 s 候选通过一轮 BLE＋ADC＋UART 混合负载。在距下一射频窗口至少 3 ms 的连接空闲间隙，以 50 ms 为最小周期采集温度 ADC 并通过 115200 baud UART 上报。配对连接记录 203 次采样上报、0 个 ADC/UART 调用错误，单次负载最长 484 µs，配对期间测得栈峰值 19,124 B，余量 400 B。RAM 绑定重连通过加密 GATT 判据，并在同一条连接上完成 60.52 s 的 58 轮 61 B 写入、通知和逐字节回读。重连窗口内的 UART 日志共收到 1,383 条采样上报，覆盖 70.51 s，包含 GATT 验收前后观察时间。
- 台架继续使用宿主随机种子。当前 WCH-Link-CH549 的 wlink 供电控制不可用，实际掉电验证待可控供电。移动端、板端熵及保持短监督时限的 Secure Connections 仍是默认配置门禁。
- 三轮烧录试验结束后均回写 448 KiB 原始 Flash 备份，并通过 OpenOCD 校验和复位。

### 19.5 台架验收清单

| 项目 | 状态 | 方法与预期 | 证据留存 |
|---|---|---|---|
| 移动端至少一台 | **通过**。红米 Note 17 Pro（Android 16）台架候选通过 Secure Connections、61 B／13 B 写入回读、RAM 绑定重连、通知及退订后静默 | 用系统蓝牙设置或通用 GATT 工具发起配对。验证设备与服务发现、61 B Write Request、13 B Write Command、通知、逐字节回读、取消订阅及断开重连。记录端侧自动升级安全级别的行为。 | 手机型号、系统版本、配对方式、对端记录、板端日志与镜像哈希 |
| 短监督时限完成配对 | **通过**。CH582M＋AX210／BlueZ 在 45 ms 连接间隔下，两轮 420 ms Secure Connections、RAM 绑定重连及加密 GATT 通过 | 保持 420 ms 监督时限复跑 Secure Connections、RAM 绑定重连和加密 GATT。记录初始时限、更新事件、ECDH 用时及断链原因。 | 板端调试环、两路 2 MHz LLE 计数及对端记录 |
| 真实掉电 | **功能复验通过**。最终导出镜像在板端所有外接线断开至少 30 s 后记录上电复位（RPOR）。供电轨电压未实测。 | 完全断开目标板的供电、调试和串口路径，保持对端绑定，重新上电后读取复位原因。 | 操作者确认、主机 USB 时间戳、复位寄存器、旧绑定重连日志 |
| 同一次供电内 RAM 绑定重连 | **通过**。正式导出镜像通过 BlueZ Secure Connections 加密重连，并连续三轮通过 LE Legacy Pairing 加密重连。Android 台架候选也已完成绑定重连。 | 配对后断开并直接重连，确认板端报告带绑定的 `Encrypted` 事件。复测 MTU 64、CCCD、61 B/13 B 写入、通知、回读和取消订阅。 | 板端 Legacy 配对与绑定加密事件及对端 GATT 日志 |
| 掉电后旧 LTK 失效 | **通过**。最终导出镜像在 RPOR 后拒绝 BlueZ 保留的旧绑定，板端记录 `0x06`，受保护 GATT 读取被拒绝。 | 同一对端持旧绑定发起加密重连并对照断链日志。 | BlueZ 绑定状态、ATT 连接错误、板端诊断环 |
| 板端熵 | **本轮台架通过**。100 万连续样本及 1,000 次软件复位重启评估通过，来源下限估计 0.810617 bit/样本。正式镜像完成 Secure Connections，记录到 SMP 使用板端派生随机数。 | 温度 ADC 最低位进入启动检查和 SHA-256 调理。模拟卡死值时固件停止 BLE 启动。 | NIST 估计、启动故障对照、SMP 调用计数和完成配对的镜像 |
| 原始固件恢复 | 每轮已执行 | 台架结束后用 wlink 回写原始 Flash 备份，通过 OpenOCD 校验并复位。 | 备份哈希、回写及校验输出 |

`wchble` 的 `examples/ch582-trouble-gatt/tools/bluez_gatt.py` 提供明文拦截与加密 GATT 验收。可传入 CubeMX 工程的三个 16 位 UUID。绑定复用以板端安全日志为证据。

短时限工作优先验证能通过既有 Embassy Crypto 接口接入的 P-256 后端。先通过现有正确性向量，再在 CH582M 测量单次 ECDH 时长与栈峰值。若无法留出可靠的调度余量，评估在 Trouble 中把密钥协商拆成可分步推进的操作。两条路径均使用表中的 420 ms 实机判据。

### 19.5 收尾验收（2026-11-28）

- 用 `wchble` `8aeb9cf` 中已提交的工具复跑 CH582M＋AX210／BlueZ。台架 Secure Connections 镜像使用 5 秒监督时限、80 B LL 载荷配置和宿主随机种子。`--security plaintext` 验证读、写及 CCCD 写入的完整 ATT `0x05` 响应。配对成功后，`--security encrypted` 通过 MTU 64、61 B 写请求、13 B 写命令、通知、回读、取消订阅与重连。板端记录两个独立的加密连接且均携带绑定，第二条连接上的受保护值读取返回 9 B。
- 保留 BlueZ 旧绑定后复位板端。再次尝试加密连接时，Trouble 拒绝旧 LTK，板端以 `0x06` 断开，宿主收到连接拒绝。该条证据覆盖软件复位。
- 上一轮已通过 Legacy 绑定重连的台架镜像，本次两次复跑均通过明文拦截。首轮 BlueZ 报告已绑定，板端缺少 `PairingComplete`，加密重连以 `0x06` 结束。复试改用新台架地址，并在 BlueZ 报告已绑定后等 2 秒再断开。板端收到完整密钥分发并报告 Legacy `PairingComplete`。板端随后重新启用广播，但未记录新 `CONNECT_IND`，宿主加密重连超时。本次 Legacy 复跑未重现此前的绑定重连通过结果。
- 复核 420 ms 对照镜像的构建清单，耗时约 805 ms 的镜像已将 `p256`、`primeorder` 和 `crypto-bigint` 设为 `opt-level=3`。本地依赖审查未找到可直接接入该 CH582M 目标且已有性能验证的替代后端。保持 420 ms 完成 Secure Connections 仍待解决，5 秒配置的通过结果只适用于对端接受相应时限的场景。
- 用独立 ADC 测量镜像在 CH582M 连续三个启动序列各采集 4,096 条温度 ADC 原值及转换耗时，期间未启动 BLE。三轮各观察到 8、9、8 个不同 ADC 值，最低位翻转分别为 2,076、2,048、2,051 次。测得采样耗时为 20–21 µs。两次后续启动使用调试器复位。原始样本仅用于噪声源表征，板端熵质量及启动健康检查仍待验证。
- CubeMX 的 1,566 项测试、lint、构建、器件校验及 CH582M BLE 导出构建通过。`wchble` 单连接紧凑配置 496 项和默认控制器 520 项通过。
- 四轮烧录试验结束后均回写原有 448 KiB Flash 并通过 OpenOCD 校验和复位。

**CH582M 新建工程仍默认关闭 BLE，M19.5 默认配置评估保持开放。** Legacy 加密重连的复跑一致性、保持 420 ms 时限的 Secure Connections、板端熵、实际掉电和移动端仍待验收。

### 19.5 Android 配对与板端熵初筛（2026-11-28）

- 使用上一轮已通过 BlueZ 的 5 秒安全候选，在红米 Note 17 Pro（Android 16）上扫描、连接并触发系统配对。用户确认系统弹出配对提示，接受后连接失败。板端最后一条会话的初始监督时限为 5,000 ms，并收到 5,000 ms 的参数更新事件。SMP 完成公钥、Confirm 和 Random 交换，随后两次收到对端 DHKey Check（`0x0d`）并在板端报告 `0x0b`。会话最终以 `0x08` 断开。Android 配对与加密 GATT 仍待通过。[Bluetooth Core 安全管理器规范](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core-61/out/en/host/security-manager-specification.html)
- 已构建独立的 Android 诊断镜像，用于对照链路层与 Trouble 的配对地址类型、IO 能力和认证标志，并区分 P-256 密钥计算失败与对端校验值比较失败。新增日志记录类型、标志与比较结果，等待下一次 Android 实测。
- 同一镜像随后在 AX210／BlueZ 上再次配对并绑定。加密连接通过 MTU 64、61 B Write Request、13 B Write Command、通知、逐字节回读与取消订阅。使用同一 RAM 绑定重连后成功读取 9 B 受保护数据。
- 用户进行物理断电并接回。主机记录一次 WCH-Link USB 约 7 秒的离线窗口，之后板端诊断环重新初始化。BlueZ 仍保留 `Paired` 和 `Bonded` 状态，旧绑定重连进入链路后以 `0x06` 断开。宿主收到 `Connection refused`，受保护 GATT 未开放。仍需补记板端供电轨与反灌检查。
- 对三个 4,096 样本的温度 ADC 采样做统计初筛。三轮原值分布存在差异，原值最长重复分别为 8、13、7。最低位的跨轮分布在这组样本中未显示显著差异。两轮后续启动为调试器复位，这批数据支持后续鉴定，仍不足以确定板端熵率或健康检查阈值。[NIST SP 800-90B](https://csrc.nist.gov/pubs/sp/800/90/b/final)
- ADC 连续采样和启动采样两个试验固件均通过离线构建。宿主帧校验覆盖 CRC、样本序号和采样迟到标志，待下一次板端原始采集。
- 用实际锁定的 `p256` 和 `primeorder` 0.14.0 构建了分步 P-256 标量乘法实验。8 组固定及边界输入、64 轮双向 ECDH 对照和不同批大小均与上游计算一致。实验实现可编译为 CH582M 目标的 `no_std` 库。
- CH582M 的独立测时固件通过 7 组固定向量。80 MHz SysTick 经外部 32.768 kHz 校准，测得 79.988720 MHz。三轮分步乘法加仿射转换总耗时 732.775–732.813 ms，65 步中最长单步为 10.896 ms，独立建表最长 17.886 ms，仿射转换为 15.135 ms。上游单次 ECDH 为 797.720–797.723 ms。下一步将这些有界步骤接入 Trouble 并按射频窗口调度，随后验证 420 ms 空口配对。
- 本轮板端实验结束后回写原有 448 KiB Flash，经 OpenOCD 校验后复位。CubeMX 1,501 项测试、器件校验、lint 与 CH582M BLE 导出构建通过。`wchble` 单连接紧凑配置通过 496 项宿主测试。

### 19.5 Android 与 BlueZ 同镜像对照（2026-11-28）

- CH582M 同一诊断镜像分别与 AX210／BlueZ、红米 Note 17 Pro（Android 16）连接。BlueZ 配对并绑定，通过 MTU 64、61 B Write Request、13 B Write Command、通知、逐字节回读、取消订阅，以及绑定重连后读取 9 B 受保护数据。诊断镜像使用台架随机种子，页对齐镜像 SHA-256 为 `5fe421dc0a23665440c9db0375d756b9aa0723e394798a1758d884761b0da549`。
- Android 用 nRF Connect 触发配对，确认后断开。末次会话的连接间隔为 47.5 ms，初始及更新后的监督时限均为 5,000 ms。`CONNECT_IND` 的 `TxAdd` 指示对端使用可解析私有地址（RPA）。Trouble 在执行 `f5`／`f6` 时使用公共地址类型。板端收到 16 B 的 `Ea`，比较失败并报告 SMP `0x0B`。对照的 BlueZ 会话使用公共地址，链路类型与 Trouble 的输入一致，`Ea` 比较通过。[Bluetooth Core 安全管理器规范](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core-61/out/en/host/security-manager-specification.html)
- Android 结论采用最后一个连接的调试环事件。诊断镜像的累计字段会保留前一条连接的比较状态，不能单独用作会话证据。该轮资料已将排查范围收敛到从 HCI 连接事件到 SMP 输入的地址传递。
- Trouble 宿主回归用公开 IRK／RPA 向量复现问题。已有绑定将连接的 RPA 解析到公共身份后，`connect_with_rpas` 保留了绑定身份，却丢失了 SMP 所用的连接地址。修复候选保留 HCI `Peer_Address` 中的随机 RPA，并优先使用 HCI 已提供的对端 RPA。回归在修复前失败，修复后通过。Trouble 109 项测试和 CH582M 候选构建通过。[Bluetooth Core HCI 连接完成事件](https://www.bluetooth.com/wp-content/uploads/Files/Specification/HTML/Core-61/out/en/host-controller-interface/host-controller-interface-functional-specification.html)
- 红米 Note 17 Pro 连接修复候选后，初始间隔为 45 ms，监督时限保持 5,000 ms。板端记录 SMP 使用的对端地址类型与 `CONNECT_IND` 一致、`Ea` 匹配、`Eb` 发出、链路加密和带绑定的 Secure Connections `PairingComplete`。`FFE1` 初始值为空。使用 nRF Connect 向 `FFE2` 发出 4 B Write Request 后，用户确认从 `FFE1` 读回 `43554245`（`CUBE`）。页对齐镜像 SHA-256 为 `87d0d991c9330bcbf87bafb0d5fc1589d17ede86cbb8d6fbdcb4d5594f541a61`。
- 同一次供电内，红米断开并重连后仍可读取该值，未再次弹出配对提示。板端记录了一次新的连接及携带 RAM 绑定的 `Encrypted` 事件，该连接没有再次执行 `PairingComplete`。Android 的长写入、无响应写入、通知及取消订阅仍待验收。
- 独立的分步 P-256 任务通过 5 项宿主测试，覆盖计算等价性、预算边界、连接代次变化、无效点及工作区原地清零。调度夹具在模拟 45 ms 连接间隔中完成 67 段运算，预算不足时保留当前进度。任务在 CH582M 目标上占 1,148 B，输入校验预算仍待板端测量。下一步将任务接入 Trouble 并复测连接栈余量。420 ms 实机配对门禁仍开放。
- 本轮保留独立的 Trouble 修复候选。板端回写原有 448 KiB Flash，通过 OpenOCD 校验后复位。CubeMX 的 1,501 项测试、lint、构建、器件校验与 CH582M BLE 导出构建均通过。

### 19.5 Android 完整回读与短监督时限复验（2026-11-28）

- 红米 Note 17 Pro 使用 nRF Connect 连接带地址修复的 `M195-Cube`，板端记录带绑定的 Secure Connections `PairingComplete`。用户重测后确认 61 B Write Request 和 13 B Write Command 均完整回读。截图分别显示 `FFE1` 的 `00` 到 `3C`、`A0` 到 `AC`，以及禁用 CCCD 后读回 `CUBE`。宏截图记录的是 `FFE1` 主动读取。手机端仍需有独立的通知收包和退订后静默证据。

### 19.5 420 ms 监督时限验收（2026-11-28）

- 同一份 CH582M 分步 ECDH 诊断镜像在 AX210／BlueZ 上连续通过两轮。每轮从无绑定状态完成 Secure Connections 配对、绑定及链路加密，随后在同一次供电内以 RAM 绑定建立两条加密 GATT 连接。轮次之间清除宿主的台架绑定并复位板端。镜像 SHA-256 为 `3818ce26ba32533eca54da3e99bc2e2f6ed0c47171bc3850090e0335bf5f970e`。
- 两轮配对及各自两条 GATT 连接的间隔均为 45 ms，初始监督时限均为 420 ms，均未收到时限更新。首次配对的时限、配对完成状态独立保留，GATT 全部完成后一次性通过 OpenOCD 读取。在这轮台架配置下，P-256 ECDH 每次分 67 段执行，最大单段为 18.764 ms，两轮耗时分别为 1,005.431 ms 和 1,006.098 ms，板端采样栈余量均为 3,364 B。
- 两轮均通过 MTU 64、61 B Write Request、13 B Write Command、相应通知及逐字节回读、CCCD 关闭后的静默，以及绑定重连后读取 9 B 受保护数据与 CCCD 重置。GATT 工具关闭第一条加密 GATT 连接后，板端记录 `0x08`，随后成功建立新的加密连接。
- 首次烧录及回写超时，重置 WCH-Link 后切换低速烧录并恢复。两轮结束后回写原有 448 KiB Flash，经 OpenOCD 校验并复位。CubeMX 1,501 项测试通过。

### 19.5 Android 通知及取消订阅验收（2026-11-29）

- 红米 Note 17 Pro（Android 16）使用 nRF Connect 连接上一节的同一份诊断镜像。手机首次写入受保护的 CCCD 时触发配对并启用链路加密。板端确认 Secure Connections `PairingComplete`，手机记录绑定成功。该会话的监督时限保持 5,000 ms，配对时连接间隔为 47.5 ms。
- 手机收到 `0x2902` 写入 `01 00` 的成功回执。向 `FFE2` 写入 `NOTIFY`（`4E 4F 54 49 46 59`）后，nRF Connect 在写入完成后 93 ms 记录 `Notification received`，来源为 `FFE1`，载荷逐字节一致。
- 手机收到 `0x2902` 写入 `00 00` 的成功回执。向 `FFE2` 写入 `QUIET`（`51 55 49 45 54`）后，直到 4.463 秒后的 `FFE1` 读取响应，手机日志没有新通知。用户确认读回 `QUIET`。移动端通知及退订静默通过。
- 验收后回写原有 448 KiB Flash，经 OpenOCD 校验并复位。

### 19.5 正式导出安全接入（2026-11-29）

CH582M 启用 BLE 后，导出接通 `wchble` 链路加密与 Trouble 的 `security`、`legacy-pairing` 特性。业务特征的读取、写入和 CCCD 写入要求链路加密。绑定保存在 RAM。Trouble 保留控制器上报的对端 RPA，并把 P-256 ECDH 按连接中的射频空闲截止时刻拆成多段。调度器查询剩余时间，每次 Host 轮询最多推进一段。断开、复位或退出时清理在途 ECDH 作业。

- 固定依赖包含 Trouble `3aa6fd2` 与三份补丁、`wchble` 安全快照、`embassy-crypto` 固定修订和随工程导出的 `Cargo.lock`。本地快照来源见 [wchble 打包记录](../patches/wchble/PROVENANCE.md)。Web ZIP、目录和 CLI 使用同一 BLE 源码包。
- 包池至少 69 B，可容纳 SMP 公钥的 64 B 数据、1 B 操作码和 4 B L2CAP 头。ATT MTU 独立限制为 64 B，单包特征值最多 61 B。
- 板端使用 HAL 默认配置采集 CH582M 内部温度 ADC 最低位，节拍 500 µs。启动先检查并丢弃 1,024 位，再检查和打包后续 1,024 位，由 SHA-256 调理出 32 B 种子。RCT 和 APT 阈值分别为 61 和 810，每样本假定最小熵 0.5 bit，误报参数为 2⁻³⁰。采样或检查失败时，固件在射频初始化前停止 BLE 启动。
- 同一板端熵用于控制器 DRBG 和 Trouble SMP。固件用控制器 DRBG 的第一个私有输出块独立初始化 SMP DRBG。启动调试记录与 SMP 取样调用次数提供验收证据。
- ECDH 建表段需要约 38 ms 的射频空闲预算，短连接间隔可能使 Secure Connections 无法推进。板端记录相关连接间隔和预算阻塞次数。
- 混合负载夹具只修改导出工程的用户区 `src/main.rs`。生成的 `start_with_idle` 在已建立连接、Host 返回且射频空闲窗至少剩 5 ms 时调用短任务。

#### 板端噪声源评估

同一块 CH582M 连续采集 1,000,000 个原始 ADC 值，取预先选定的最低位。NIST 非 IID 初始估计 `H_I = 0.810617` bit/样本。随后在 1,000 次软件复位中关闭采样期串口输出，逐轮检查、丢弃首 1,024 位，用后续 1,000 位构造重启矩阵。行估计 `H_r = 0.818242`，列估计 `H_c = 0.825270`。重启验证通过，三项最小值为 0.810617 bit/样本。两批静默重启采集间均回写并校验原固件。启动窗口和后续采样的最长重复为 19，参考值最大出现次数为 575，未触发 RCT 或 APT。数据范围为本轮台架、单板和软件复位。使用 NIST 工具修订 `87c104d0ed4cbc96103e7b8b38d6f2c7e0a6b289`。[NIST SP 800-90B](https://csrc.nist.gov/pubs/sp/800/90/b/final) · [评估工具](https://github.com/usnistgov/SP800-90B_EntropyAssessment)

#### 导出构建与配对复跑

Web ZIP、目录和 CLI 产物各自通过 `cargo build --release --locked`。目录导出使用不同工程名并重复写入一次，第二次没有覆写文件。依赖档案重打包两次逐字节一致，文件清单与实机验收用的源码哈希一致。CubeMX 的 1,517 项测试、类型检查、ESLint、Vite 构建和设备数据校验通过。解包后的 Trouble 和 ECDH 作业分别通过 116 项和 5 项宿主测试。

正式镜像第一次配对时，ECDH 作业已完成，但 Trouble 在 68 B 包池构造 SMP 公钥报文时发生越界。包池增至 69 B，并独立限制 ATT MTU。修复后的镜像对 517 B MTU 请求返回 64 B。明文读、写和 CCCD 写入分别收到 ATT `0x05`。BlueZ 配对和绑定成功，绑定重连后的 61 B Write Request、13 B Write Command、通知、逐字节回读及停订静默均通过。

#### 正式镜像的长连接和混合负载

使用正式 Web ZIP，仅在用户区 `src/main.rs` 加入 ADC 和 UART 测试任务。固件 ELF SHA-256 为 `214646e8968a2caf7dd7ec4270e590b441358ae1319b57327f51ba0836a0b026`，刷写镜像 SHA-256 为 `b31babc5c448da28475a50f9c40e33aeeebfc2fe76da830238aae3a2167e88d2`。首次刷写后独立校验 Flash，使用 WCH-Link 复位并用空口扫描确认启动。

- 同一条加密 ACL 跑满 1,800 s，完成 302 轮 61 B 写请求、通知和精确回读。台架每轮事务结束后等待约 5 s，实际周期约 6 s。原脚本对计划轮数的断言因事务开销未达到预期，持续时间和全部事务的逐字节断言已执行完毕。长测连接间隔 45 ms，初始监督时限 420 ms。
- 与上述连接重叠的 1,798 s 校验窗口收到 35,960 条连续 ADC/UART 帧。平均 20 Hz，最大板端采样间隔 62.538 ms。窗口两端各留 1 s 用于对齐宿主 ATT 计时和串口时间戳。
- 板端完成 67 个 ECDH 分段，总耗时 1,005.446 ms，最长单段 18.799 ms。调试环的采样栈余量为 6,740 B。SMP 随机源累计调用 2 次，包含配对阶段取样。复位对照中，模拟 ADC 位卡死的镜像打印 `BLE disabled: board entropy Repetition`，空口扫描未发现该镜像。
- 台架结束后回写 448 KiB 原固件，校验通过后复位。

### 19.5 正式镜像真实掉电复验（2026-11-29）

- 使用本节已记录 SHA-256 的正式导出镜像（提交 `cecce63`）。掉电前完成 BlueZ 配对和绑定，加密重连读取 9 B 受保护数据。板端 `R8_RESET_STATUS` 低三位读到 `0x00`，作为软件复位对照。
- WCH-Link 是目标板唯一供电来源。操作者先拔 WCH-Link USB，断开目标板所有供电、调试和串口线，完全隔离至少 30 s，再按原接线接回。主机记录调试器 USB 离线 40.259 s。上电后未执行软件复位即尝试旧绑定，并读取 `R8_RESET_STATUS` 低三位为 `0x01`（RPOR）。本轮无万用表或示波器，供电轨电压未实测。[WCH CH582/CH583 寄存器定义](https://github.com/openwch/ch583/blob/main/EVT/EXAM/SRC/StdPeriphDriver/inc/CH583SFR.h)
- BlueZ 仍报告 `Bonded: yes`。同一对端尝试用原绑定建立加密 ATT 连接时收到 `ECONNREFUSED`（111），受保护读取未执行。板端诊断环记录断链码 `0x06`。
- 取证后清除本轮台架的旧绑定。再次扫描未发现广播，经一次软件复位后恢复广播。新配对、绑定、受保护 GATT 和加密重连全部通过。
- 清除台架测试绑定，回写 448 KiB 原固件，经 OpenOCD 校验并用 WCH-Link 复位。

### 19.5 正式镜像 LE Legacy Pairing 加密重连复验（2026-11-29）

- 使用 `cecce63` 正式导出的同一份 CH582M 镜像，刷写镜像 SHA-256 为 `b31babc5c448da28475a50f9c40e33aeeebfc2fe76da830238aae3a2167e88d2`。通过 BlueZ 管理接口为 AX210 临时关闭 Secure Connections，测试结束后核对适配器设置恢复到测试前状态。[BlueZ 管理接口](https://github.com/bluez/bluez/wiki/MGMT#set-secure-connections)
- 连续完成三轮。每轮先清除台架设备的宿主绑定并软件复位板端，再以 `NoInputNoOutput` 配对。BlueZ 均报告配对和绑定成功。板端均记录 Legacy `PairingComplete`（`0x50:2`），ECDH 分段计数均为 0。
- 每轮初始 ACL 断开后，在同一次供电和启动中用既有 RAM 绑定重连。首次配对和加密重连的连接间隔均为 45 ms，初始监督时限均为 420 ms，诊断环未记录时限更新。板端均记录携带绑定的 `Encrypted`（`0x52:1`），重连未重新配对。
- 三轮加密重连均通过 MTU 64、CCCD 初值、61 B 写请求、13 B 写命令、逐字节通知与回读，以及取消订阅后静默。最后一次 ATT 事务完成后，读取板端诊断环核实配对类型及重连事件。
- 清除台架测试绑定，回写 448 KiB 原固件，经 OpenOCD 校验后用 WCH-Link 复位。

## 4. 代码落点与验收记录

| 领域 | 接入点与验证 |
|---|---|
| 器件和外设模型 | `data/devices/ch582m/`、`src/model/peripherals/`、`src/model/conflicts/rules/bleRules.ts`。以同一模型驱动用量、冲突、UI 能力和生成器；设备数据用 `npm run validate:device` 核验。 |
| 工程与 UI | `src/views/PeripheralsView.vue`、`src/views/PeripheralWorkspaceView.vue`、`src/views/ProjectSettingsView.vue`、`src/controllers/project.ts`、`src/services/projectFile.ts`。覆盖新旧 cube.json 往返、启用和停用、后端切换与预览。 |
| 生成与导出 | `src/model/codegen/ch5xx/`、`src/services/projectExport.ts`、`scripts/verify-build*`。为无 blob 后端接通 `verify:build --ble`。常规门禁为 Vitest、ESLint、Vite build、device validate 和实际 Rust 构建。 |
| 固件与证据 | 使用 `wchble` 同版本的 CH582M 示例与 BlueZ 工具，按固定配置记录版本、启动方式、最终 ELF SHA-256、烧录校验、UART、对端日志、通过范围和失败轮次。已验证的 smoke 与 CubeMX 导出固件分别记账。 |

### 19.3 历史内存基线

对 `b704af7` 的 `riscv32imc` 试编译，链路示例的 `.highcode`、`.data` 和 `.bss` 合计 13,392 B。独立类型探针测得 `SoftRunner` 为 17,424 B，其中每个 `ConnectionBridge` 为 6,912 B。按 19.3 的单连接配置，Trouble `HostResources` 类型为 1,488 B。这些尺寸来自分开的产物，完整 GATT 固件采用上面的最终链接图和运行测量。
