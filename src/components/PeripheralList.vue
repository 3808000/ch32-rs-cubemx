<script lang="ts">
// 外设分类推导（PeripheralList / QuickMenu / PeripheralsView 共用）：
// 可配置/片内外设来自 peripherals.json（USART/SPI/I2C/ADC/onChip），按统一描述的
// categoryKey / categoryLabel 归类；标签、顺序与归类全部来自模型，UI 不复制类别规则
// （模型新增类别 key（如 timers）时本文件零改动）。
// 仅展示实例（描述未覆盖的 TIM/RCC 等）从 remap 信号推导，按 id 类别回退到既有分类。
import type { DeviceData } from '@/model/types'
import { categoryOfPeripheral, peripheralOfSignal } from '@/model/device'
import { listPeripheralDescriptors } from '@/model/peripherals/descriptor'

export interface PeriCategory {
  key: string
  label: string
  ids: string[]
}

/** 已知分类顺序；模型给出未列出的 key 时排在其后（仍会展示，不丢实例）。 */
const CATEGORY_ORDER = ['connectivity', 'wireless', 'analog', 'timers', 'system']

/** 无描述提供标签时的兜底标签（描述给 categoryLabel 时以模型为准）。 */
const CATEGORY_LABELS: Record<string, string> = {
  connectivity: 'Connectivity',
  wireless: 'Wireless',
  analog: 'Analog',
  timers: 'Timers',
  system: 'System',
}

/** 保持 M20 以前列表顺序的分类（实例名升序）。 */
const SORTED_KEYS = new Set(['timers', 'system'])

export function derivePeriCategories(data: DeviceData): PeriCategory[] {
  const groups = new Map<string, { label?: string; ids: string[] }>()
  const groupOf = (key: string): { label?: string; ids: string[] } => {
    let group = groups.get(key)
    if (!group) {
      group = { ids: [] }
      groups.set(key, group)
    }
    return group
  }

  // 可配置/片内外设统一走描述列表，按模型给出的 categoryKey 归类（不在 UI 复制类别规则）。
  const descriptors = listPeripheralDescriptors(data.peripherals)
  for (const d of descriptors) {
    const group = groupOf(d.categoryKey)
    if (!group.label) group.label = d.categoryLabel
    if (!group.ids.includes(d.id)) group.ids.push(d.id)
  }

  // M19：片上 BLE（无 AF 引脚，实例与后端来自数据；未声明 ble 的芯片不显示入口）
  const ble = data.peripherals.ble
  if (ble) {
    const group = groupOf('wireless')
    if (!group.label) group.label = ble.category ?? CATEGORY_LABELS.wireless
    if (!group.ids.includes(ble.instance)) group.ids.push(ble.instance)
  }

  // 描述覆盖之外、由 remap 信号声明的实例（仅展示实例，如 TIM3）：避免与片内外设重复。
  const known = new Set(descriptors.map((d) => d.id))
  for (const e of data.remap.entries) {
    const id = peripheralOfSignal(e.signal)
    if (!id || known.has(id)) continue
    const group = groupOf(categoryOfPeripheral(id) === 'timer' ? 'timers' : 'system')
    if (!group.ids.includes(id)) group.ids.push(id)
  }

  const rank = (key: string): number => {
    const index = CATEGORY_ORDER.indexOf(key)
    return index < 0 ? CATEGORY_ORDER.length : index
  }
  return [...groups.entries()]
    .filter(([, group]) => group.ids.length > 0)
    .sort(([a], [b]) => rank(a) - rank(b))
    .map(([key, group]) => ({
      key,
      label: group.label ?? CATEGORY_LABELS[key] ?? key,
      ids: SORTED_KEYS.has(key) ? [...group.ids].sort() : group.ids,
    }))
}
</script>

<script setup lang="ts">
// 外设列表（左 320px）：搜索 + Filter by Category + Show All + 手风琴分类 + 计数徽标
// 过滤区拆到 components/peripherals/PeripheralListFilters.vue，本组件保留分类推导与手风琴树。
import { computed, reactive, ref } from 'vue'
import { Box } from '@element-plus/icons-vue'
import { useProjectStore } from '@/controllers/project'
import { derivePeripheralUsage } from '@/model/peripherals'
import EmptyState from '@/components/common/EmptyState.vue'
import PeripheralListFilters from '@/components/peripherals/PeripheralListFilters.vue'

const props = defineProps<{ selectedId?: string | null }>()
const emit = defineEmits<{ select: [id: string] }>()

const store = useProjectStore()
const search = ref('')
const categoryFilter = ref('All')
const showAll = ref(true)
const openMap = reactive<Record<string, boolean>>({})

const categories = computed(() => derivePeriCategories(store.deviceData))

// 启用状态（来自 AF/ANALOG 引脚 + 显式启用）
const enabledMap = computed(() => {
  const m = new Map<string, boolean>()
  for (const u of derivePeripheralUsage(store.config, store.deviceData)) m.set(u.id, u.enabled)
  const ble = store.deviceData.peripherals.ble
  if (ble) m.set(ble.instance, store.config.features.ble === true)
  return m
})

const categoryOptions = computed(() => [
  { value: 'All', label: `All (${totalCount.value})` },
  ...categories.value.map((c) => ({ value: c.label, label: `${c.label} (${c.ids.length})` })),
])

const totalCount = computed(() => categories.value.reduce((n, c) => n + c.ids.length, 0))

const visibleCategories = computed(() => {
  const q = search.value.trim().toLowerCase()
  return categories.value
    .filter((c) => categoryFilter.value === 'All' || c.label === categoryFilter.value)
    .map((c) => ({
      ...c,
      ids: c.ids.filter(
        (id) => (!q || id.toLowerCase().includes(q)) && (showAll.value || enabledMap.value.get(id) === true),
      ),
    }))
    .filter((c) => c.ids.length > 0)
})

function isOpen(key: string) {
  return openMap[key] ?? true
}

function toggleCategory(key: string) {
  openMap[key] = !isOpen(key)
}

function onClickItem(id: string) {
  emit('select', id)
}
</script>

<template>
  <div class="peripheral-list">
    <!-- 过滤行 -->
    <PeripheralListFilters
      v-model:search="search"
      v-model:category-filter="categoryFilter"
      v-model:show-all="showAll"
      :category-options="categoryOptions"
      :total-count="totalCount"
    />

    <!-- 手风琴分类 -->
    <div class="pl-tree">
      <div v-for="cat in visibleCategories" :key="cat.key" class="pl-category">
        <button type="button" class="pl-cat-head" @click="toggleCategory(cat.key)">
          <span class="pl-caret" :class="{ expanded: isOpen(cat.key) }">▸</span>
          <span class="pl-cat-label">{{ cat.label }}</span>
          <span class="pl-cat-badge">{{ cat.ids.length }}</span>
        </button>
        <div v-show="isOpen(cat.key)" class="pl-items">
          <button
            v-for="id in cat.ids"
            :key="id"
            type="button"
            class="pl-item"
            :class="{ selected: props.selectedId === id }"
            @click="onClickItem(id)"
          >
            <span class="pl-item-dot" :class="{ on: enabledMap.get(id) === true }" />
            <span class="pl-item-name">{{ id }}</span>
          </button>
        </div>
      </div>

      <EmptyState
        v-if="visibleCategories.length === 0"
        :icon="Box"
        title="没有匹配的外设"
        description="调整搜索词或分类过滤条件"
      />
    </div>
  </div>
</template>

<style scoped>
.peripheral-list {
  width: var(--mx-list-panel-w);
  flex-shrink: 0;
  background: var(--mx-surface);
  border-right: 1px solid var(--mx-border);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.pl-tree {
  flex: 1;
  overflow-y: auto;
  padding: 6px 0;
}
.pl-cat-head {
  display: flex;
  align-items: center;
  gap: 6px;
  width: 100%;
  border: none;
  background: transparent;
  padding: 7px 12px;
  font-size: var(--mx-fz-body);
  font-weight: 600;
  color: var(--mx-text);
  cursor: pointer;
  text-align: left;
}
.pl-cat-head:hover {
  background: var(--mx-accent-soft);
}
.pl-caret {
  font-size: 10px;
  color: var(--mx-text-muted);
  transition: transform 0.15s;
  display: inline-block;
}
.pl-caret.expanded {
  transform: rotate(90deg);
}
.pl-cat-badge {
  margin-left: auto;
  font-size: 11px;
  color: var(--mx-text-muted);
  background: #f2f4f7;
  border-radius: 8px;
  padding: 1px 8px;
}
.pl-items {
  display: flex;
  flex-direction: column;
}
.pl-item {
  display: flex;
  align-items: center;
  gap: 8px;
  border: none;
  background: transparent;
  padding: 5px 12px 5px 30px;
  font-size: var(--mx-fz-body);
  font-family: var(--mx-font-mono);
  color: var(--mx-text-secondary);
  cursor: pointer;
  text-align: left;
}
.pl-item:hover {
  background: var(--mx-accent-soft);
  color: var(--mx-accent);
}
.pl-item.selected {
  background: var(--mx-accent-soft);
  color: var(--mx-accent);
  font-weight: 600;
  box-shadow: inset 2px 0 0 var(--mx-accent);
}
.pl-item-dot {
  width: 6px;
  height: 6px;
  border-radius: 50%;
  background: #d0d5dd;
  flex-shrink: 0;
}
.pl-item-dot.on {
  background: var(--mx-success);
}
</style>
