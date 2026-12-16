<script setup lang="ts">
// 只读运行读数（实际频率 / 占空比 / 时钟域）：纯展示。
// 是否出现、显示哪些行由 model.peripheralReadouts 按能力决定，视图层不写实例/芯片条件。
import type { ReadoutRow } from '@/components/peripherals/types'

defineProps<{ rows: ReadoutRow[] }>()
</script>

<template>
  <div class="pc-readouts">
    <div class="pc-readouts-title">运行读数</div>
    <div class="pc-readouts-list">
      <div v-for="(row, index) in rows" :key="`${row.label}-${index}`" class="pc-readout-row">
        <span class="pc-readout-label">{{ row.label }}</span>
        <span class="pc-readout-value">{{ row.value }}</span>
      </div>
    </div>
  </div>
</template>

<style scoped>
.pc-readouts {
  border: 1px solid var(--mx-border);
  border-radius: var(--mx-radius-button);
  background: var(--mx-surface);
  padding: 8px 12px;
}
.pc-readouts-title {
  font-size: var(--mx-fz-label);
  font-weight: 600;
  color: var(--mx-text-secondary);
  margin-bottom: 4px;
}
.pc-readouts-list {
  display: flex;
  flex-direction: column;
  gap: 3px;
}
.pc-readout-row {
  display: flex;
  align-items: baseline;
  justify-content: space-between;
  gap: 12px;
  font-size: var(--mx-fz-label);
  min-height: 22px;
}
.pc-readout-label {
  color: var(--mx-text-muted);
  flex-shrink: 0;
}
.pc-readout-value {
  color: var(--mx-text);
  font-family: var(--mx-font-mono);
  text-align: right;
  overflow-wrap: anywhere;
}
</style>