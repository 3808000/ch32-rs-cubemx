# 归档：历史 BLE 材料

本目录只保留与当前产品无关的历史材料，供查阅；不参与 `npm test` / `vue-tsc` / `eslint` / `vite build` / `validate:device`，也不随导出分发。

## 当前保留

| 路径 | 说明 |
|---|---|
| `ble-native/` | M19 Phase B–D 自研 BLE 实现（已退役）的史料；历史基线见 `docs/m19-native-ble-baseline.md` |

## 已删除的旧材料

WCH blob BLE shim（`vendor-src/ch5xx-ble/`）、基于它的历史 CH583 EVT 示例（`ble-evt-tests/`）、对应生成器与测试（`codegen/`、`tests/`）已从工作树删除。这些内容可在提交 `2bfd26b` 追溯，不要从本目录引用或构建。

当前 BLE 主线为 `wchble` + Trouble Host（无 blob），契约见 `docs/M19_NATIVE_BLE_CONTRACT.md`。
