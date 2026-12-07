<script setup lang="ts">
// Parameter Settings 面板：按数据层 ParamSpec 渲染 select / number / switch 控件。
// 所有外设类型的参数表单结构完全同构（由数据驱动），因此由本组件统一承担，避免按类别复制模板。
import { computed } from 'vue'
import type { Conflict, ParamSpec } from '@/model/types'
import CollapsiblePanel from '@/components/common/CollapsiblePanel.vue'

const props = defineProps<{
  entries: [string, ParamSpec][]
  params: Record<string, string | number | boolean>
  disabled?: boolean
  /** 该实例的公共冲突；parameter 命中的错误贴到对应字段。 */
  conflicts?: Conflict[]
  /** 表单控件 id 前缀（卡片传入实例 id，避免多卡片重复）。 */
  idPrefix?: string
}>()

const open = defineModel<boolean>('open', { required: true })

const emit = defineEmits<{
  (e: 'change', key: string, value: string | number | boolean): void
}>()

/** 按参数名索引参数级错误（数据/冲突语义来自模型，UI 只负责就近展示）。 */
const fieldErrors = computed(() => {
  const out: Record<string, { message: string; level: Conflict['level'] }> = {}
  for (const c of props.conflicts ?? []) {
    if (c.parameter && !out[c.parameter]) out[c.parameter] = { message: c.message, level: c.level }
  }
  return out
})

const controlId = (key: string) => `peri-param-${props.idPrefix ?? 'peripheral'}-${key}`
</script>

<template>
  <CollapsiblePanel v-model:open="open" title="Parameter Settings">
    <div class="pc-form">
      <div v-for="[key, spec] in entries" :key="key" class="pc-form-row" :class="{ 'has-error': !!fieldErrors[key] }">
        <label class="pc-form-label" :for="controlId(key)" :title="key">{{ spec.label ?? key }}</label>
        <div class="pc-form-control">
          <el-select
            v-if="spec.kind === 'select'"
            :id="controlId(key)"
            :model-value="String(params[key])"
            :aria-label="spec.label ?? key"
            :aria-invalid="!!fieldErrors[key]"
            :aria-describedby="fieldErrors[key] ? `${controlId(key)}-error` : undefined"
            size="small"
            class="pc-control"
            :disabled="disabled"
            @change="(v: string) => emit('change', key, v)"
          >
            <el-option v-for="o in spec.options ?? []" :key="String(o)" :label="String(o)" :value="String(o)" />
          </el-select>
          <el-input-number
            v-else-if="spec.kind === 'number'"
            :id="controlId(key)"
            :model-value="fieldErrors[key] ? undefined : Number(params[key])"
            :min="spec.min"
            :max="spec.max"
            :precision="spec.integer ? 0 : undefined"
            :step="spec.integer ? 1 : undefined"
            :placeholder="fieldErrors[key] ? '待修正' : undefined"
            :aria-label="spec.label ?? key"
            :aria-invalid="!!fieldErrors[key]"
            :aria-describedby="fieldErrors[key] ? `${controlId(key)}-error` : undefined"
            size="small"
            class="pc-control"
            :disabled="disabled"
            @change="(v: number | undefined) => v !== undefined && v !== null && emit('change', key, v)"
          />
          <el-switch
            v-else
            :id="controlId(key)"
            :model-value="Boolean(params[key])"
            :aria-label="spec.label ?? key"
            :aria-invalid="!!fieldErrors[key]"
            :aria-describedby="fieldErrors[key] ? `${controlId(key)}-error` : undefined"
            size="small"
            :disabled="disabled"
            @change="(v: boolean) => emit('change', key, v)"
          />
          <div v-if="fieldErrors[key]" :id="`${controlId(key)}-error`" class="pc-field-error" :class="fieldErrors[key].level">
            {{ fieldErrors[key].message }}
          </div>
        </div>
      </div>
      <div v-if="entries.length === 0" class="pc-empty-note">该实例在数据层没有参数定义。</div>
    </div>
  </CollapsiblePanel>
</template>

<style scoped>
.pc-form-row {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
  min-height: 38px;
}
.pc-form-label {
  font-size: var(--mx-fz-body);
  color: var(--mx-text-secondary);
  flex-shrink: 0;
  padding-top: 5px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
.pc-form-control {
  width: 200px;
  display: flex;
  flex-direction: column;
  align-items: flex-end;
  gap: 3px;
}
.pc-control {
  width: 200px;
}
.has-error .pc-control :deep(.el-input__wrapper),
.has-error .pc-control :deep(.el-input-number) {
  box-shadow: 0 0 0 1px var(--mx-error) inset;
}
.pc-field-error {
  font-size: var(--mx-fz-label);
  line-height: 1.4;
  color: var(--mx-error);
  text-align: right;
  overflow-wrap: anywhere;
}
.pc-field-error.warning {
  color: var(--mx-warning);
}
.pc-empty-note {
  font-size: var(--mx-fz-label);
  color: var(--mx-text-muted);
  padding: 4px 0;
}
</style>
