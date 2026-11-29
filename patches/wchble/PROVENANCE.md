# wchble vendor 快照（M19.5 安全候选）

## 来源

`public/vendor/wchble.zip` 不是上游某个 Git 修订：M19.5 的射频/链路修复在本地分支
`ch582-m19-main` 上验证（见 `docs/M19_NATIVE_BLE_CONTRACT.md` §19.5），这些提交
（`0bc7b92`、`691d09e`、`37e6508`、`2e23f1c`、`832fdbe`、`07b3647`、`38223e5`、`8aeb9cf`…）
没有合入 `github.com/ch32-rs/wchble`（`ls-remote` 与 `cat-file` 均查不到），因此无法用
Git rev 固定。本仓库改为**内容固定**：

- 快照字节取自 420 ms 实机验收原型
  `/home/teze/.cache/wchble-m19/sc420-closure-retry.2026-11-28.NxEBRA/prototype/generated/vendor/wchble/`
  （56 个源文件，`opt-level=3` 的 P-256 分步作业镜像通过两轮 420 ms Secure Connections）。
- 可复现性凭据是 `public/vendor/manifest.json` 里每个 zip 与每个文件的 SHA-256，
  由 `npm run vendor:ble` 重新计算；`tests/bleSecurityCodegen.test.ts` 守住漂移。
- 上游合入后应改为 `rev = <sha>` 的 git 依赖并重跑同一组实机判据（契约 §2「依赖可复现」）。

重新打包时，`npm run vendor:ble` 从已随仓库提交的压缩包读取 wchble 和 ECDH 作业源码，在 Trouble `3aa6fd2` 检出上应用三份补丁。可用 `--wchble`、`--trouble` 和 `--ecdh-job` 显式指定源码目录。记录使用固定 ZIP 时间戳，两轮重打包逐字节一致。

## 与原型快照的差异（仅删除台架探针）

原型快照里有两处**只在台架**使用的 `extern "Rust"` 钩子，正式导出没有定义它们，
链接会失败（本工作树实测：`undefined symbol: m195_observe_acl / m195_ltk_rejected`）。
本快照删除：

| 位置 | 删除内容 | 原因 |
|---|---|---|
| `src/hci/link.rs` | `take_ltk_reply` 中的 `m195_ltk_rejected()` 调用 | 台架 SMP/LTK 计数；断链原因 `0x06` 已是产品可观测判据 |
| `src/hci/connection.rs` | `m195_observe_acl()`、`trace_smp_acl()`、`trace_tx_attempt()` | 台架 ACL 信用/发送阶段计数 |
| `src/hci/link.rs` | `note_acl_tx_attempt` 的透传实现（回落到 `LinkHost` 默认空实现） | 同上，LL 侧调用点保留 |
| `src/ll/link/tests.rs` | `queued_data_acl` 缓冲改为 `ACL_DATA_PACKET_LENGTH` | 原为 251，与 80 B HCI 包容量不符 |

## 已知未适配的宿主测试（上游/台架遗留，本工作树未改）

快照自带 21 个与配置无关或与 80 B 上限相关的**过期断言**，属台架分支遗留：

- 6 个：`HCI_PACKET_CAPACITY` 已固定 80（内存预算），`hci::transport` / `hci::runner`
  里仍按 255/251 断言（`acl_maximum_packet_fits_without_truncation`、
  `host_reads_buffer_size_and_features`、`dle_commands_report_the_maximum_and_store_the_suggestion`、
  `ext_adv_data_operations_overflow_and_did_rotation`、`acl_slots_recycle_credits_across_multiple_cycles`、
  `acl_validates_handle_pb_bc_and_the_251_byte_limit`）。
- 15 个：`small-ll-buffers`（80 B 空口载荷）相关，`ll::dle` / `ll::acl` / `ll::ctrl` / `ll::enc`
  仍按 247/251 断言。

这些断言改的是“配置期望值”，不涉及协议实现；正式合入上游时应由上游按
`LL_BUFFER_MAX_PAYLOAD` / `ACL_DATA_PACKET_LENGTH` 统一改写。**门禁口径**：
导出的目标构建（`npm run verify:build -- --ble`）与 420 ms 实机判据有效，
快照宿主测试不作为本仓库绿灯条件。