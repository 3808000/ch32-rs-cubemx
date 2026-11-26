# 归档：WCH blob BLE（shim）与 CH58x BLE 生成路径

**归档日期**：2026-11-26
**裁决**：shim 路线（WCH 预编译 `LIBCH58xBLE.a` 封装）与 CH58x BLE 生成路径**全部归档**。即使既有实机测试通过，也不具备继续维护的价值；BLE 主线改为 `wchble`（自研 Controller/LL/RF/HCI）+ Trouble Host（无 blob）。

## 为什么归档

- 产品目标从「包装 WCH 预编译协议栈」转为「无 blob 的自研 BLE 栈」，shim 不再有交付价值。
- shim 的实机结论（M17/M18）只证明 blob 可用，不能迁移到 wchble；继续维护会分散主线投入。
- 归档而非删除：保留历史实现与证据，便于查阅与必要时从 git 历史恢复。

## 内容清单

| 路径 | 原位置 | 说明 |
|---|---|---|
| `vendor-src/ch5xx-ble/` | `vendor-src/ch5xx-ble/` | ch5xx-hal 的 BLE shim（ffi/gap/gatt/gattservapp/linkdb + WCH 预编译 `.a`），M17 移植 |
| `ble-evt-tests/` | `ble-evt-tests/` | M18 对照 WCH CH583 EVT 的 22 个测试 bin（全部基于 shim） |
| `ble-native/` | `ble-native/` | M19 Phase B–D 自研 BLE 实现（已退役；历史基线见 `docs/m19-native-ble-baseline.md`） |
| `codegen/ch5xx/ble.ts`、`codegen/ch5xx/templates/bleRs.ts` | `src/model/codegen/ch5xx/` | ch5xx 后端的 shim BLE 生成器 |
| `codegen/ch58x/ble.ts`、`codegen/ch58x/templates/bleRs.ts` | `src/model/codegen/ch58x/` | ch58x 后端的 BLE 生成器 |
| `tests/ch5xxBleCodegen.test.ts`、`tests/ch58xBleCodegen.test.ts` | `tests/` | shim BLE 生成器测试 |

## 归档后的产品行为

- `data/devices/ch582m/peripherals.json` 的 `ble.backends` 只声明 `wchble`（`exportable: false`）。
- BLE 开启时，冲突规则与生成器都报 `BLE_BACKEND_UNSUPPORTED`（error）：
  「shim 已归档；wchble 生成后端尚未接通（M19 19.4），当前无法导出 BLE 工程」。
- 导出层不再打包 `ch5xx-ble.zip`；`scripts/build-hal5xx-vendor.mjs` 只打包 `ch5xx-hal.zip`。
- `npm run verify:build -- --ble` 直接以退出码 2 失败，不再尝试构建 blob 工程。
- 旧 `cube.json` 中的 `ble.backend: "shim"` 在解析时被忽略（不崩、不往返写回）。

## 不构建 / 不参与 CI

本目录的文件不参与 `npm test` / `vue-tsc` / `eslint` / `vite build` / `validate:device`，也不随导出产物分发。归档内工程保留原 `Cargo.toml`，如需复活请从 git 历史恢复到原路径并恢复对应生成器接线。

## 相关证据文档（保留，不归档）

- `docs/CH58X_BLE_CONTRACT.md`、`docs/CH5XX_BACKEND_CONTRACT.md`
- `docs/M18_BLE_EVT_CONTRACT.md`、`docs/m18-evt-specs.md`、`docs/m18-cleanroom-spike.md`
- `docs/m19-native-ble-baseline.md`