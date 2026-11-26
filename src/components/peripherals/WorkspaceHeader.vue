<script setup lang="ts">
import { ArrowLeft, Document } from '@element-plus/icons-vue'

defineProps<{ category: string; name: string; docUrl: string }>()
const emit = defineEmits<{ back: [] }>()
</script>

<template>
  <div class="ws-head">
    <div class="ws-head-left">
      <button type="button" class="ws-back" @click="emit('back')">
        <el-icon :size="13"><ArrowLeft /></el-icon>
        Back to list
      </button>
      <div class="ws-title">
        <div class="ws-category">{{ category }}</div>
        <div class="ws-name">{{ name }}</div>
      </div>
      <slot />
    </div>
    <div class="ws-head-right">
      <a class="doc-link" :href="docUrl" target="_blank" rel="noopener">
        <el-icon :size="13"><Document /></el-icon> Open documentation
      </a>
      <slot name="actions" />
    </div>
  </div>
</template>

<style scoped>
.ws-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 12px;
  padding: 14px 20px 10px;
  border-bottom: 1px solid var(--mx-border);
  background: var(--mx-surface);
}
.ws-head-left {
  display: flex;
  align-items: center;
  gap: 12px;
  min-width: 0;
  flex-wrap: wrap;
}
.ws-head-right {
  display: flex;
  align-items: center;
  gap: 14px;
  flex-shrink: 0;
  margin-inline-start: auto;
}
.ws-back {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  border: none;
  background: transparent;
  color: var(--mx-text-secondary);
  font-size: var(--mx-fz-label);
  cursor: pointer;
  white-space: nowrap;
  padding: 4px 6px;
  border-radius: 6px;
}
.ws-back:hover {
  background: var(--mx-accent-soft);
  color: var(--mx-accent);
}
.ws-title {
  min-width: 0;
}
.ws-category {
  font-size: 11px;
  color: var(--mx-text-muted);
  line-height: 1.2;
}
.ws-name {
  font-size: var(--mx-fz-page-title);
  font-weight: 600;
  color: var(--mx-text);
  line-height: 1.3;
}
.doc-link {
  display: flex;
  align-items: center;
  gap: 4px;
  font-size: var(--mx-fz-label);
  color: var(--mx-accent);
  text-decoration: none;
}
.doc-link:hover {
  text-decoration: underline;
}
</style>
