<script setup lang="ts">
// 导出计划预览（纯视图）：展示「将新建/更新/删除/保留/冲突」计数与关键文件清单。
// plan 由 services/projectExport 的 inspect() 构建；本组件不做任何 IO 或决策。
import { computed } from 'vue'
import type { ExportPlanEntry } from '@/model/types'
import type { ExportPlanSummary } from '@/services/exportPlan'

const props = defineProps<{
  plan: ExportPlanEntry[]
  summary: ExportPlanSummary
  /** 目标目录是否可读；false 时目录导出被中止（引导改用 ZIP） */
  readable: boolean
  /** 是否读到上次导出 manifest */
  manifestFound?: boolean
}>()

const creates = computed(() => props.plan.filter((e) => e.action === 'create'))
const updates = computed(() => props.plan.filter((e) => e.action === 'update'))
const deletes = computed(() => props.plan.filter((e) => e.action === 'delete'))
const obsolete = computed(() => props.plan.filter((e) => e.obsolete === true))
const writes = computed(() => [...creates.value, ...updates.value])
const conflictCount = computed(() => props.summary.conflict)
</script>

<template>
  <div class="plan-preview">
    <el-alert
      v-if="!readable"
      type="error"
      :closable="false"
      show-icon
      title="无法读取目标目录内容：已中止目录导出以保护已有文件。请检查目录读取权限后重试，或改用 ZIP 归档导出。"
      class="plan-alert"
    />
    <div class="plan-summary">
      <el-tag type="success" effect="plain">将新建 {{ summary.create }}</el-tag>
      <el-tag type="primary" effect="plain">更新 {{ summary.update }}</el-tag>
      <el-tag type="danger" effect="plain">删除 {{ summary.delete }}</el-tag>
      <el-tag type="info" effect="plain">保留 {{ summary.unchanged }}</el-tag>
      <el-tag type="warning" effect="plain">冲突 {{ conflictCount }}</el-tag>
      <el-tag v-if="obsolete.length > 0" type="warning" effect="plain">
        过期手改 {{ obsolete.length }}
      </el-tag>
    </div>
    <p v-if="!manifestFound && readable" class="plan-hint">
      目标目录没有有效清单。已有且内容不同的文件会按冲突处理，请核对选择的策略。
    </p>
    <p v-else-if="conflictCount > 0" class="plan-hint">
      过期手改文件默认保留，不会随冲突策略批量删除。请逐项确认后再写入。
    </p>

    <el-collapse v-if="obsolete.length > 0" class="plan-collapse">
      <el-collapse-item :title="`过期手改文件（${obsolete.length}，本次不再生成，默认保留）`" name="obsolete">
        <code v-for="item in obsolete" :key="item.path" class="plan-path">{{ item.path }}</code>
      </el-collapse-item>
    </el-collapse>
    <el-collapse v-if="deletes.length > 0" class="plan-collapse">
      <el-collapse-item :title="`将删除的生成文件（${deletes.length}，仅 generated 组）`" name="delete">
        <code v-for="item in deletes" :key="item.path" class="plan-path">{{ item.path }}</code>
      </el-collapse-item>
    </el-collapse>
    <el-collapse v-if="writes.length > 0" class="plan-collapse">
      <el-collapse-item
        :title="`将写入的文件（新建 ${creates.length} / 更新 ${updates.length}）`"
        name="write"
      >
        <code v-for="item in writes" :key="item.path" class="plan-path">{{ item.path }}</code>
      </el-collapse-item>
    </el-collapse>
  </div>
</template>

<style scoped>
.plan-preview {
  border: 1px solid var(--mx-border);
  border-radius: var(--mx-radius-card);
  background: var(--mx-surface);
  padding: 12px;
  margin-bottom: 12px;
  min-width: 0;
}
.plan-alert {
  margin-bottom: 10px;
}
.plan-summary {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}
.plan-hint {
  margin: 8px 0 0;
  font-size: var(--mx-fz-label);
  color: var(--mx-text-muted);
  line-height: 1.5;
}
.plan-collapse {
  margin-top: 6px;
}
.plan-path {
  display: block;
  font-family: var(--mx-font-mono);
  font-size: 12px;
  color: var(--mx-text-secondary);
  padding: 2px 0;
  overflow-wrap: anywhere;
}
</style>