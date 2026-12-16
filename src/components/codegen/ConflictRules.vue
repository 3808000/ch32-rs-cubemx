<script setup lang="ts">
// 冲突规则表（纯视图）：为每个 conflict 文件逐个选择 skip/overwrite/backup/base-merge。
// 默认值由上层从 plan.resolution 初始化；本组件只上报选择结果。
// M21.1：手改过的过期生成文件（obsolete）只提供「保留（默认）」/「显式删除」两项，
// 不参与类别级策略的批量 overwrite，避免误删。
import { computed } from 'vue'
import type { ConflictResolution, ExportPlanEntry } from '@/model/types'
import type { ConflictResolutions } from '@/services/projectExport'

const props = defineProps<{
  conflicts: ExportPlanEntry[]
  modelValue: ConflictResolutions
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: ConflictResolutions): void
}>()

const options: { value: ConflictResolution; label: string }[] = [
  { value: 'skip', label: '跳过（保留现状）' },
  { value: 'overwrite', label: '覆盖（写入生成内容）' },
  { value: 'backup', label: '备份后覆盖（生成 .bak）' },
  { value: 'base-merge', label: '标记区合并（Cargo.toml）' },
]

// 过期手改文件：默认保留；显式选择 overwrite 才删除该文件。
const obsoleteOptions: { value: ConflictResolution; label: string }[] = [
  { value: 'skip', label: '保留（不删除，默认）' },
  { value: 'overwrite', label: '删除该文件（显式确认）' },
]

const obsoleteCount = computed(() => props.conflicts.filter((e) => e.obsolete === true).length)

function optionsFor(entry: ExportPlanEntry) {
  return entry.obsolete === true ? obsoleteOptions : options
}

function current(entry: ExportPlanEntry): ConflictResolution {
  if (entry.obsolete === true) {
    return props.modelValue[entry.path] === 'overwrite' ? 'overwrite' : 'skip'
  }
  return props.modelValue[entry.path] ?? entry.resolution ?? 'skip'
}

function change(entry: ExportPlanEntry, value: string | number | boolean | undefined): void {
  if (value !== 'skip' && value !== 'overwrite' && value !== 'backup' && value !== 'base-merge') {
    return
  }
  if (entry.obsolete === true && value !== 'skip' && value !== 'overwrite') return
  emit('update:modelValue', { ...props.modelValue, [entry.path]: value })
}
</script>

<template>
  <div v-if="conflicts.length > 0" class="conflict-rules">
    <div class="rules-title">逐文件处理冲突</div>
    <div v-for="entry in conflicts" :key="entry.path" class="conflict-row">
      <div class="conflict-meta">
        <code class="conflict-path">{{ entry.path }}</code>
        <span class="conflict-group">{{ entry.group }}</span>
        <el-tag v-if="entry.obsolete === true" type="warning" size="small">过期手改文件</el-tag>
      </div>
      <el-tag v-if="entry.group === 'user_code'" type="info" size="small">用户区永不覆盖</el-tag>
      <el-select
        v-else
        :model-value="current(entry)"
        size="small"
        class="conflict-select"
        @change="(v: string) => change(entry, v)"
      >
        <el-option
          v-for="opt in optionsFor(entry)"
          :key="opt.value"
          :label="opt.label"
          :value="opt.value"
        />
      </el-select>
    </div>
    <p v-if="obsoleteCount > 0" class="rules-hint rules-hint-obsolete">
      本次不再生成的手改文件默认保留，不受类别级冲突策略影响。
      只有在此处逐文件选择「删除该文件」才会移除。
    </p>
    <p class="rules-hint">
      「标记区合并」只替换 Cargo.toml 中 <code># &gt;&gt;&gt; ch32-cubemx generated &gt;&gt;&gt;</code> 到
      <code># &lt;&lt;&lt; ch32-cubemx generated &lt;&lt;&lt;</code> 之间的内容；其它文件没有标记区时按覆盖处理。
    </p>
  </div>
</template>

<style scoped>
.conflict-rules {
  border: 1px solid var(--mx-border);
  border-radius: var(--mx-radius-card);
  background: var(--mx-surface);
  padding: 12px;
  margin-bottom: 12px;
  min-width: 0;
}
.rules-title {
  font-size: var(--mx-fz-body);
  font-weight: 600;
  color: var(--mx-text);
  margin-bottom: 8px;
}
.conflict-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 6px 0;
  border-top: 1px solid var(--mx-border);
}
.conflict-meta {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
.conflict-path {
  font-family: var(--mx-font-mono);
  font-size: 12px;
  color: var(--mx-text-secondary);
  overflow-wrap: anywhere;
}
.conflict-group {
  flex-shrink: 0;
  font-size: 11px;
  color: var(--mx-text-muted);
}
.conflict-select {
  flex-shrink: 0;
  width: 190px;
}
.rules-hint {
  margin: 8px 0 0;
  font-size: var(--mx-fz-label);
  color: var(--mx-text-muted);
  line-height: 1.5;
}
.rules-hint-obsolete {
  color: var(--mx-warning);
}
.rules-hint code {
  font-family: var(--mx-font-mono);
  font-size: 11px;
}
</style>