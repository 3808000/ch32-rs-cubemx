<script lang="ts">
// 视图层公共常量与暴露类型：
// - 卡片 DOM id（QuickMenu scrollIntoView 定位用）
// - 折叠状态注入键（Collapse all / Expand all 跨组件控制卡片分区）
// - PeripheralConfigCardApi：工作区页头调用的 defineExpose API（类型留在视图层）
import type { InjectionKey } from 'vue'

export const PERIPHERAL_COLLAPSE_KEY: InjectionKey<Record<string, boolean>> = Symbol('peripheral-collapse')

export const cardDomId = (id: string): string => `peri-card-${id}`

export type { PeripheralConfigCardApi } from '@/components/peripherals/types'
</script>

<script setup lang="ts">
// 外设配置卡片（§8.6）：分类小标题 + 名称 + 状态徽标 + Activate/Deactivate 链接；
// Parameter Settings 按数据层 params spec + 当前 mode 渲染；remap 下拉切换时重分配 AF 引脚（走覆盖确认）；
// 引脚分配状态行缺失标黄；启用但缺引脚时显示 store.conflicts 中该外设的警告。
// workspace=true 时隐藏卡片头（由 PeripheralWorkspaceView 提供页头），并通过 defineExpose 暴露激活 API。
import { computed, inject } from 'vue'
import { useProjectStore } from '@/controllers/project'
import { usePinOverwrite } from '@/components/pinout/usePinOverwrite'
import { derivePeripheralUsage } from '@/model/peripherals'
import Card from '@/components/common/Card.vue'
import StatusBadge from '@/components/common/StatusBadge.vue'
import ParamSettings from '@/components/peripherals/ParamSettings.vue'
import PinRemapPanel from '@/components/peripherals/PinRemapPanel.vue'
import AdcParams from '@/components/peripherals/AdcParams.vue'
import DisplaySignals from '@/components/peripherals/DisplaySignals.vue'
import ReadoutList from '@/components/peripherals/ReadoutList.vue'
import ConflictList from '@/components/peripherals/ConflictList.vue'
import { peripheralCategoryLabel } from '@/components/peripherals/labels'
import type {
  AdcChannelRow,
  DisplaySignalRow,
  PinStatusRow,
  ReadoutRow,
  RemapOption,
} from '@/components/peripherals/types'
import {
  findPeripheralDescriptor,
  planActivationPins,
  roleKeysOf,
  type PeripheralDescriptor,
} from '@/model/peripherals/descriptor'
import { peripheralReadouts } from '@/model/peripherals/readouts'
import { isTimerUpdate } from '@/model/peripherals/timer'
import TimerUpdateIrq from '@/components/peripherals/TimerUpdateIrq.vue'
import {
  MODE_PARAM_KEY,
  filterParamsForMode,
  isCodegenSupported,
  rolesForMode,
  selectedMode,
} from '@/model/peripherals/modes'

const props = withDefaults(defineProps<{ id: string; workspace?: boolean }>(), { workspace: false })

const store = useProjectStore()
const { requestPeripheral } = usePinOverwrite(store)

// ---- 实例查找（数据驱动） ----
const instance = computed<PeripheralDescriptor | null>(() =>
  findPeripheralDescriptor(store.deviceData.peripherals, props.id),
)

// ---- 使用推导 ----
const usage = computed(() => derivePeripheralUsage(store.config, store.deviceData).find((u) => u.id === props.id))

// ---- 分类标签（描述优先，仅展示实例按 id 类别回退） ----
const categoryLabel = computed(() => peripheralCategoryLabel(instance.value, props.id))

// ---- 只读运行读数（实际频率 / 占空比 / 时钟域；由 model 按能力给出，空则不展示） ----
const readouts = computed<ReadoutRow[]>(() => peripheralReadouts(store.config, store.deviceData, props.id))

// ---- 当前 mode 与参数集 ----
const mode = computed(() => selectedMode(instance.value?.modes ?? [], usage.value?.params))
/** 实例数据声明的全部可用角色（如编码器 ch1/ch2；coreRoles 保持 ch1 兼容 PWM）。 */
const availableRoleKeys = computed(() => (instance.value ? roleKeysOf(instance.value) : []))
const modeRoleKeys = computed(() =>
  rolesForMode(mode.value, instance.value?.coreRoles ?? [], availableRoleKeys.value),
)
const codegenBlocked = computed(() => !!mode.value && !isCodegenSupported(mode.value))
/** 定时器 Update interrupt 模式（判定与模型 timer.ts 同源）；缺省 PWM 为 false。 */
const isUpdateMode = computed(() => isTimerUpdate(instance.value, usage.value?.params ?? {}))
/** 显式无引脚模式（mode.pins:[]）：隐藏 remap/通道 UI，不显示缺 CH1。 */
const pinlessMode = computed(
  () => instance.value?.pinModel === 'af' && mode.value !== null && modeRoleKeys.value.length === 0,
)

// ---- remap 选项（摘要形如 `remap 0: TX=PD5 RX=PD6`） ----
const remapOptions = computed<RemapOption[]>(() => {
  const inst = instance.value
  if (!inst || inst.pinModel !== 'af' || pinlessMode.value) return []
  return inst.remaps.map((r) => {
    const core = modeRoleKeys.value
    const summary = core.filter((role) => r.roles[role]).map((role) => `${role.toUpperCase()}=${r.roles[role]}`).join(' ')
    const extra = Object.keys(r.roles).length > core.length ? ' …' : ''
    return { value: r.remap, label: `remap ${r.remap}: ${summary}${extra}` }
  })
})

// ---- 引脚分配状态行（缺失标黄） ----
const pinStatus = computed<PinStatusRow[]>(() => {
  const inst = instance.value
  const u = usage.value
  if (!inst || !u || pinlessMode.value) return []
  if (inst.pinModel !== 'af') {
    return u.pins.map((p) => ({ label: p.role, pin: p.pin, ok: true }))
  }
  const core = modeRoleKeys.value
  const assigned = new Map(u.pins.map((p) => [p.role, p.pin]))
  const rows: PinStatusRow[] = core.map((role) => ({ label: role.toUpperCase(), pin: assigned.get(role) ?? null, ok: assigned.has(role) }))
  for (const p of u.pins) {
    if (!core.includes(p.role)) rows.push({ label: p.role.toUpperCase(), pin: p.pin, ok: true })
  }
  return rows
})

// ---- ADC 通道分配状态 ----
const adcStatus = computed<AdcChannelRow[]>(() => {
  const inst = instance.value
  if (!inst || inst.pinModel !== 'analog') return []
  return inst.channels.map((ch) => {
    const a = store.assignments.find((x) => x.mode === 'ANALOG' && x.function === ch.channel)
    return { channel: ch.channel, pin: ch.pin, assignedPin: a?.pin ?? null }
  })
})

// ---- 该外设的冲突（启用但缺引脚等） ----
const peripheralConflicts = computed(() => store.conflicts.filter((c) => c.peripheral === props.id))
const nonParameterConflicts = computed(() => peripheralConflicts.value.filter((c) => !c.parameter))

// ---- 仅展示模式（定时器等，从 remap 数据推导信号映射） ----
const displaySignals = computed<DisplaySignalRow[]>(() => {
  if (instance.value) return []
  const prefix = `${props.id}_`
  const map = new Map<string, { pin: string; remap: number }[]>()
  for (const e of store.deviceData.remap.entries) {
    if (!e.signal.startsWith(prefix)) continue
    const arr = map.get(e.signal) ?? []
    arr.push({ pin: e.pin, remap: e.remap })
    map.set(e.signal, arr)
  }
  return [...map.entries()].map(([signal, list]) => ({ signal, list }))
})

// ---- 参数表（按当前 mode 过滤） ----
const paramEntries = computed(() =>
  filterParamsForMode(Object.entries(instance.value?.params ?? {}), mode.value),
)

// ---- 折叠状态（受 PeripheralsView 的 Collapse all / Expand all 控制） ----
const collapseStates = inject(PERIPHERAL_COLLAPSE_KEY, null)
const paramsOpen = computed({
  get: () => collapseStates?.[`${props.id}:params`] ?? true,
  set: (v: boolean) => {
    if (collapseStates) collapseStates[`${props.id}:params`] = v
  },
})
const pinsOpen = computed({
  get: () => collapseStates?.[`${props.id}:pins`] ?? true,
  set: (v: boolean) => {
    if (collapseStates) collapseStates[`${props.id}:pins`] = v
  },
})

// ---- 动作 ----
/**
 * 激活、切换模式与动态引脚参数（如互补 PWM pairs）共用同一份计划。
 * 目标模式通过 selectedMode(modes, 合并后 params) 解析动态子集引脚与参数；
 * 所有覆盖和释放都经 requestPeripheral 整组确认后才提交。
 */
async function activate(
  modeId?: string,
  remap?: number,
  paramOverrides?: Record<string, string | number | boolean>,
): Promise<void> {
  const inst = instance.value
  const u = usage.value
  if (!inst || !u) return
  const params = { ...u.params, ...(paramOverrides ?? {}) }
  if (modeId) params[MODE_PARAM_KEY] = modeId
  const nextMode = selectedMode(inst.modes, params)
  if (nextMode && !isCodegenSupported(nextMode)) {
    store.notify(`${inst.id} 的 ${nextMode.label} mode 已由 HAL 支持，但代码生成尚未实现，暂不能激活`, 'warning')
    return
  }
  if (nextMode) params[MODE_PARAM_KEY] = nextMode.id

  // 无 AF 引脚（ADC/片内外设）或数据无 remap 档：只切换启用状态，不分配引脚。
  if (inst.pinModel !== 'af' || inst.remaps.length === 0) {
    store.setPeripheral(inst.id, { enabled: true, params })
    return
  }

  const target = inst.remaps.find(r => r.remap === (remap ?? u.remap)) ?? inst.remaps[0]
  const available = roleKeysOf(inst)
  const roleKeys = rolesForMode(nextMode, inst.coreRoles, available)
  const planned = planActivationPins(inst.kind, inst.id, target.roles, roleKeys)
  const targetPins = new Set(planned.map(t => t.pin))
  const defaultRemap = inst.remaps[0]?.remap
  // 已按同一路由（AF + 信号 + remap）分配的引脚不再重复申请覆盖，避免无谓确认与标签丢失。
  const sameRoute = (t: { pin: string; signal: string }) => {
    const existing = store.assignmentOf(t.pin)
    return (
      existing?.mode === 'AF'
      && existing.function === t.signal
      && (existing.remap === target.remap || (existing.remap === undefined && target.remap === defaultRemap))
    )
  }
  const targets = planned.filter(t => !sameRoute(t))
  // 定时器各模式独占实例，切换时一并清理残留通道（含互补通道）。串口等外设仍由用户管理可选引脚。
  const release = u.pins
    .filter(p => !targetPins.has(p.pin) && (inst.driver === 'timer' || inst.coreRoles.includes(p.role)))
    .map(p => p.pin)
  const state = nextMode?.pins?.length !== 0 ? { enabled: true, params, remap: target.remap } : { enabled: true, params }
  // 三对互补输出换档时把受影响的主脚和互补脚放进同一个确认框。
  const grouped = nextMode?.id === 'complementary' || mode.value?.id === 'complementary'
  await requestPeripheral(inst.id, state, targets, release, grouped ? 'group' : 'each')
}

/** 工作区已整组确认停用时无需逐个重复询问。 */
async function deactivate(releasePins = true, confirmEachPin = true): Promise<void> {
  const u = usage.value
  if (!u) return
  const state = { ...store.peripherals[u.id], enabled: false, params: store.peripherals[u.id]?.params ?? {} }
  await requestPeripheral(u.id, state, [], releasePins ? u.pins.map(p => p.pin) : [], confirmEachPin ? 'each' : 'confirmed')
}

/** 卡片头 Activate/Deactivate 链接（workspace 模式由页头对话框调用 activate/deactivate）。 */
async function setActive(active: boolean): Promise<void> {
  if (active) {
    await activate()
    return
  }
  await deactivate(true)
}

async function setParam(key: string, value: string | number | boolean): Promise<void> {
  const inst = instance.value
  const u = usage.value
  if (!inst || !u) return
  const params = { ...u.params, [key]: value }
  const nextMode = selectedMode(inst.modes, params)
  if (nextMode) {
    const nextRoles = rolesForMode(nextMode, inst.coreRoles, availableRoleKeys.value)
    const modeChanged = nextMode.id !== mode.value?.id
    const pinsChanged = nextRoles.length !== modeRoleKeys.value.length
      || nextRoles.some((role, i) => role !== modeRoleKeys.value[i])
    // 动态模式（如互补 PWM 的 pairs）改变所需通道时，与模式切换走同一整组确认/撤回计划。
    if (modeChanged || pinsChanged) {
      await activate(nextMode.id, undefined, params)
      return
    }
  }
  store.setPeripheral(props.id, {
    enabled: u.enabled,
    params,
    remap: inst.pinModel === 'af' ? (u.remap ?? undefined) : undefined,
  })
}

function switchRemap(target: number) {
  if (pinlessMode.value) return
  if (instance.value?.remaps.some(row => row.remap === target)) return activate(undefined, target)
}

defineExpose({ activate, deactivate, setActive })
</script>

<template>
  <Card :id="cardDomId(id)" class="peri-card" :class="{ 'is-workspace': workspace }">
    <!-- 卡片头：分类小标题 + 名称 + 状态徽标 + Activate/Deactivate 链接（workspace 由页头替代） -->
    <div v-if="!workspace" class="pc-head">
      <div class="pc-title">
        <div class="pc-category">{{ categoryLabel }}</div>
        <div class="pc-name">{{ id }}</div>
      </div>
      <div class="pc-head-right">
        <template v-if="instance">
          <StatusBadge :active="usage?.enabled ?? false" />
          <a class="pc-toggle" @click.prevent="setActive(!usage?.enabled)">{{ usage?.enabled ? 'Deactivate' : 'Activate' }}</a>
        </template>
        <StatusBadge v-else :active="false" inactive-text="Display" />
      </div>
    </div>

    <template v-if="instance && usage">
      <!-- 未激活：蓝色信息条 + 参数置灰（workspace 模式由页头/模式选择面板替代） -->
      <el-alert
        v-if="!usage.enabled && !workspace"
        type="info"
        :closable="false"
        class="pc-info"
        title="Peripheral Not Configured"
        description="点击右上角 Activate 启用后可配置参数与引脚。"
      />

      <div class="pc-body" :class="{ disabled: !usage.enabled }">
        <!-- 当前 mode 与代码生成能力提示 -->
        <div v-if="mode && workspace" class="pc-mode-line">
          <span class="pc-mode-label">Mode</span>
          <!-- 只按已提交的模式显示选中态，取消覆盖确认时不改变控件状态。 -->
          <el-button-group
            v-if="usage.enabled && instance.driver === 'timer' && instance.modes.length > 1"
            :aria-label="`${id} 工作模式`"
          >
            <el-button
              v-for="option in instance.modes"
              :key="option.id"
              size="small"
              :type="option.id === mode.id ? 'primary' : 'default'"
              :aria-pressed="option.id === mode.id"
              :disabled="!isCodegenSupported(option)"
              @click="option.id !== mode.id && activate(option.id)"
            >{{ option.label }}</el-button>
          </el-button-group>
          <span v-else class="pc-mode-value">{{ mode.label }}</span>
          <el-tag v-if="codegenBlocked" size="small" type="warning">代码生成待支持</el-tag>
        </div>

        <!-- Parameter Settings（按 mode 过滤参数） -->
        <ParamSettings
          v-model:open="paramsOpen"
          :entries="paramEntries"
          :params="usage.params"
          :disabled="!usage.enabled"
          :conflicts="peripheralConflicts"
          :id-prefix="id"
          @change="setParam"
        />

        <!-- 只读运行读数（实际频率 / 占空比 / 时钟域）：仅当模型按能力给出读数时展示 -->
        <ReadoutList v-if="readouts.length" :rows="readouts" />

        <!-- 片内外设时钟源兜底提示：数据声明 clockSource 且模型未给读数（读数已含时钟域时不重复） -->
        <div v-if="instance.clockSource && !readouts.length" class="pc-clock-hint">时钟源：{{ instance.clockSource }}</div>

        <TimerUpdateIrq v-if="isUpdateMode && usage.enabled && instance.updateIrq" :irq="instance.updateIrq" />

        <!-- AF 外设：Remap / 引脚分配（显式无引脚模式如 Update interrupt 隐藏） -->
        <PinRemapPanel
          v-if="instance.pinModel === 'af' && !pinlessMode"
          v-model:open="pinsOpen"
          :options="remapOptions"
          :remap="usage.remap"
          :rows="pinStatus"
          :disabled="!usage.enabled"
          @remap-change="switchRemap"
        />

        <!-- Analog 外设：ADC 通道状态；pinModel=none 仅展示参数 -->
        <AdcParams v-else-if="instance.pinModel === 'analog'" v-model:open="pinsOpen" :rows="adcStatus" />
      </div>

      <!-- 启用但缺引脚等冲突警告 -->
      <ConflictList v-if="usage.enabled && nonParameterConflicts.length" :conflicts="nonParameterConflicts" />
    </template>

    <!-- 仅展示（定时器等）：remap 数据推导的信号映射表 -->
    <DisplaySignals v-else :rows="displaySignals" />
  </Card>
</template>

<style scoped>
.peri-card {
  padding: 0;
}
.peri-card.is-workspace {
  box-shadow: none;
}
.pc-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 16px 10px;
}
.pc-category {
  font-size: var(--mx-fz-label);
  color: var(--mx-text-muted);
}
.pc-name {
  font-size: var(--mx-fz-card-title);
  font-weight: 600;
  color: var(--mx-text);
  margin-top: 1px;
}
.pc-head-right {
  display: flex;
  align-items: center;
  gap: 10px;
}
.pc-toggle {
  font-size: var(--mx-fz-label);
  color: var(--mx-accent);
  cursor: pointer;
}
.pc-toggle:hover {
  text-decoration: underline;
}
.pc-info {
  margin: 0 16px 8px;
}
.pc-body {
  padding: 12px 16px 14px;
  display: flex;
  flex-direction: column;
  gap: 10px;
}
.pc-body.disabled {
  opacity: 0.55;
  pointer-events: none;
}
.pc-clock-hint {
  font-size: var(--mx-fz-label);
  color: var(--mx-text-muted);
}
.pc-mode-line {
  display: flex;
  align-items: center;
  gap: 8px;
  font-size: var(--mx-fz-label);
}
.pc-mode-label {
  color: var(--mx-text-muted);
}
.pc-mode-value {
  font-weight: 600;
  color: var(--mx-text);
}
</style>
