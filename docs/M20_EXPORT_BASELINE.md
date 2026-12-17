# M20.0 导出基线与 CI 构建门禁

2026-12-01 · 基线提交 [`e5238bb`](https://github.com/3808000/ch32-rs-cubemx/commit/e5238bbc19fd0fc01211c8735b139536315dff55)

## 1. 目的：两份探针，输入不同

| 探针 | 输入 | 证明 | 不证明 |
| --- | --- | --- | --- |
| 导出基线 `tests/fixtures/m20/**` | 显式固定七组配置（引脚、外设、时钟预设写死），直接调用 `generateProject` | 同一配置重新生成逐文件字节不变（生成器/数据/模板回归） | 生成物能编译 |
| 真实构建 `.github/workflows/ci.yml` | `verify:build` 按芯片数据**自动推导**配置（首个可用 remap、自动分配引脚等），解包 `public/vendor/*.zip` 后 `cargo build` | 生成物在干净环境可编译 | 导出字节未变 |

两者输入不同、结论互补：基线失败说明生成物变了，构建失败说明 HAL/工具链/模板编译问题。
本里程碑**不新增 CLI 子命令**；基线不含 `vendor/**` 与 `report.html`（默认关闭）。

## 2. 标识（只有三项是锁定）

| 项 | 值 | 性质 |
| --- | --- | --- |
| 代码基线 | `e5238bbc19fd0fc01211c8735b139536315dff55` | 锁定（基线提交） |
| ch32-hal | `a0863ebcc1082f64e508b73d3b944f119b0db77b` | 锁定（基线 JSON 断言） |
| ch5xx-hal | `875651b693ef437e045d023171adaf052a07525c` | 锁定（基线 JSON 断言） |
| 生成器版本 | `ch32-rs-cubeMX@0.1.0` | 记录值，不单独断言 |
| Node | CI 22；本机 24.21.0 | CI 配置，非锁定 |
| Rust | stable / nightly 通道（生成工程 `rust-toolchain.toml` 选择） | 通道约定，未钉日期或小版本 |

## 3. 哈希方案与更新

1. `generateProject(config, data)` 产出文件；README 时间戳固定 `2026-01-01T00:00:00Z`
   （`vi.useFakeTimers({ toFake: ['Date'] })`）。
2. 每个文件按 UTF-8 取 SHA-256；路径用**码元排序**（不用 `localeCompare`，避免 ICU/区域设置差异）。
3. 断言顺序：错误列表为空 → 代表产物在场（`REQUIRED_PATHS`）→ 文件清单一致 → 逐文件哈希一致。
4. 另测确定性（连续生成两次哈希一致）与可重现（`cube.json` 回读后重生成哈希不变）。
5. `cube.json` 的 JSON 键序参与字节，同样属于导出契约。

更新基线（仅在确认变更为预期后）：

```bash
M20_UPDATE_BASELINE=1 npx vitest run tests/m20ExportBaseline.test.ts
git diff tests/fixtures/m20/export-baseline.json   # 逐条复核
```

## 4. 用例与 CI 矩阵

基线七例（`REQUIRED_PATHS` 覆盖关键代表产物，防止文件悄悄变少）：

| 用例 | 芯片 / 运行时 | 时钟 | 关键代表产物 |
| --- | --- | --- | --- |
| `ch32v003-blocking` | CH32V003F4P6 / blocking | 48MHz HSI | Cargo、rv32ec target json、clock/pins/exti/usart/adc |
| `ch32v103-blocking` | CH32V103C8T6 / blocking | 72MHz HSI | usart/spi/i2c/adc |
| `ch32v203-embassy` | CH32V203C8T6 / embassy | 144MHz HSI | main.rs、usart/spi/i2c/adc（异步 + DMA） |
| `ch32v307-blocking` | CH32V307VCT6 / blocking | 144MHz HSI | 自定义 `riscv32imfc` target、clock |
| `ch32x035-blocking` | CH32X035C8T6 / blocking | 48MHz HSI | clock、spi |
| `ch32h417-dual` | CH32H417QEU6 / blocking | 400MHz HSI | 两核 `main.rs`、两核 Cargo、`xtask/src/main.rs`、v3f usart、v5f clock |
| `ch582m-ble` | CH582M / embassy + BLE | 80MHz PLL | `Cargo.lock`、`main.rs`、ble/board/diag/entropy |

CI 单矩阵（`rust-build`，四项并行，全部阻断）：

| case | 命令 | 依据 |
| --- | --- | --- |
| `ch32-blocking-tier3` | `--chip CH32V003F4P6` | nightly + rust-src + build-std，rv32ec tier-3 |
| `ch32-async` | `--chip CH32V203C8T6 --embassy` | stable + Embassy/DMA |
| `ch582m-ble` | `--chip CH582M --ble --clock32k lse` | ch5xx-hal + wchble/Trouble，`--locked` |
| `h417-dual` | `--chip CH32H417QEU6` | `cargo xtask build` 逐核构建两套自定义 target；本地已通过，托管 CI 待首跑 |

环境：`ubuntu-latest` + Node 22；`rustup` 预装 stable/nightly 通道（nightly 带 rust-src 与
llvm-tools-preview），补 `riscv32imac`（stable）/`riscv32imc`（nightly）目标，不钉日期或小版本。
**不设** `CH32_HAL_DIR`/`CH5XX_HAL_DIR`/`CH5XX_DATA_DIR`，不使用本机 `reference/`；HAL 由
`scripts/verify-build*` 从与正式导出同源的 `public/vendor/*.zip` 落盘。仅缓存
`~/.cargo/registry` 与 `~/.cargo/git`（四项共用 key）。

## 5. 证据（2026-12-01）

| 项 | 结果 | 执行方 |
| --- | --- | --- |
| 独立检出 `e5238bb`，安装依赖并复制基线测试和夹具，以 `M20_UPDATE_BASELINE=1` 重建 | 更新模式下 12 例通过，`cmp` 确认重建 JSON 与工作区基线逐字节一致 | 项目经理复核 |
| 默认六芯片 blocking（V003/V203/CH582M/V103/X035/V307） | 本地 `verify:build` 全部通过 | 团队实测 |
| V203 `--embassy` / CH582M `--ble --locked` / H417 `cargo xtask build` | 本地全部通过 | 团队实测 |
| 用正式导出逻辑生成 V003、V203 异步、CH582M BLE 与 H417 四个固定配置 | 文件 SHA-256 全部匹配基线，四份工程均实际构建成功 | 项目经理复核 |
| V003、H417 和 CH582M BLE 的 CLI vendor 文件与发布包比对 | 文件集合及内容完全一致，依次为 413、413 和 442 项 | 二级代理核验、项目经理复核 |
| GitHub Actions / 其他平台托管 CI 首跑 | **尚未触发** | — |
| 本机基线测试 | 11 例通过。调整一个预期哈希会定位到对应文件 | 团队实测 |
| 本机 `lint` / `build` / `validate:device` / `npm test` | 通过，器件数据 0 错误、0 警告，65 个文件共 1,528 项测试通过 | 团队实测 |
| 四条 CI 命令仅生成（默认 ZIP 源） | V003 16 / V203 16 / CH582M 19 / H417 31 个文件 | 本次 |

Rust 构建验证使用本机已安装的工具链和依赖缓存。托管 CI 的首跑结果待记录，板上功能沿用对应里程碑的台架验收记录。

## 6. 支持状态

| 组合 | 状态 |
| --- | --- |
| 六芯片 blocking（默认 verify 列表：V003/V203/CH582M/V103/X035/V307） | 本地真实构建通过；CI 矩阵取 V003/V203/CH582M 代表，V103/X035/V307 未进矩阵 |
| V203 异步 / CH582M BLE | 本地真实构建通过 |
| H417 双核 | 矩阵第四项（阻断）；本地 `cargo xtask build` 通过，托管 CI 未触发 |
| CH582M 非 BLE | 由 `tests/ch5xxCodegen.test.ts` 覆盖，未进基线/矩阵 |
| 板上功能 | 不覆盖 |

## 7. 待查

1. 托管 CI 首跑结果与各项耗时（决定超时与缓存是否需调整）。
2. nightly 通道随上游漂移，基线只锁 HAL rev；完全可复现需生成器支持钉 nightly 日期（超出 20.0）。
3. 基线断言两套 HAL 的修订标识。BLE 发布包另有 `public/vendor/manifest.json`，HAL 发布包的字节校验采用本轮 ZIP 对照。

## 8. 基线变更记录

| 日期 | 变更 | 原因 |
| --- | --- | --- |
| 2026-12-01 | 建立七个用例初始基线（HAL `a0863eb` / ch5xx `875651b`） | M20.0 固化 `e5238bb` 已有能力 |
