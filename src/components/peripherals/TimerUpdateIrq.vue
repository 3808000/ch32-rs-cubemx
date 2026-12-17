<script setup lang="ts">
import { computed } from 'vue'
import { useProjectStore } from '@/controllers/project'
import { interruptIndex, irqDisplayName, irqKey } from '@/model/irq'

const props = defineProps<{ irq: string }>()
const store = useProjectStore()
const table = computed(() => store.deviceData.interrupts)
const name = computed(() => irqDisplayName(props.irq, table.value))
const vector = computed(() => table.value.irqs.find(i => i.name === name.value))
const config = computed(() => interruptIndex(store.interrupts, table.value).get(irqKey(props.irq)))
const enabled = computed(() => config.value?.enabled === true)
const priority = computed(() => config.value?.priority ?? 0)
</script>

<template>
  <section class="timer-irq" :data-irq="name">
    <strong>NVIC 中断</strong>
    <div class="row">
      <span>启用 {{ name }} 更新中断<span v-if="vector">（IRQ {{ vector.number }}）</span></span>
      <el-switch
        :model-value="enabled"
        size="small"
        :aria-label="`启用 ${name} 更新中断`"
        @change="(value: boolean | string | number) => store.setInterrupt(irq, { enabled: value === true })"
      />
    </div>
    <div class="row">
      <span>中断优先级</span>
      <el-select
        :model-value="priority"
        size="small"
        class="priority"
        :disabled="!enabled"
        :aria-label="`${name} 中断优先级`"
        @change="(value: number) => store.setInterrupt(irq, { enabled, priority: value })"
      >
        <el-option v-for="n in 16" :key="n" :label="`P${n - 1}`" :value="n - 1" />
      </el-select>
    </div>
    <p v-if="!enabled" class="warning">请显式启用 {{ name }} 中断后再导出工程。</p>
    <p v-else>{{ name }} 已启用，优先级为 P{{ priority }}。停用外设时会保留 NVIC 配置。</p>
  </section>
</template>

<style scoped>
.timer-irq {
  border: 1px solid var(--mx-border);
  border-radius: var(--mx-radius-button);
  padding: 8px 12px;
  color: var(--mx-text-secondary);
  font-size: var(--mx-fz-label);
}
.row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  min-height: 34px;
  font-size: var(--mx-fz-body);
}
.priority {
  width: 120px;
}
p {
  margin: 0;
  line-height: 1.5;
  color: var(--mx-text-muted);
}
.warning {
  color: var(--mx-warning);
}
</style>
