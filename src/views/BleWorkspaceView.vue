<script setup lang="ts">
// M19：BLE 单实例工作区。BLE 不是 AF 引脚外设，配置复用 store.ble / features.ble；
// 实例与资源占用来自 data/devices/<chip>/peripherals.json 的 ble 节。
// M19.5：唯一栈 wchble + Trouble（无后端选择 UI）；仅芯片默认 HAL 后端可新开 BLE。
import { computed } from 'vue'
import { Setting } from '@element-plus/icons-vue'
import WorkspaceHeader from '@/components/peripherals/WorkspaceHeader.vue'
import { useProjectStore } from '@/controllers/project'
import { useBleFields } from '@/components/peripherals/useBleFields'
import { applyClockPreset, matchPreset } from '@/model/clock'
import { BLE_NAME_BUDGET } from '@/model/conflicts/rules/bleRules'
import type { BleConfig } from '@/model/types'
import StatusBadge from '@/components/common/StatusBadge.vue'

const props = defineProps<{ id: string }>()

const store = useProjectStore()
const cap = computed(() => store.deviceData.peripherals.ble)
const active = computed(() => store.features.ble)
const clockPreset = computed(() =>
  store.deviceData.clock.presets.find((preset) => preset.id === cap.value?.clockPreset),
)
const clockReady = computed(() =>
  matchPreset(store.deviceData.clock, store.clockConfig)?.id === clockPreset.value?.id,
)
function applyBleClock() {
  if (!clockPreset.value) return
  const spec = store.deviceData.clock
  store.setClock(applyClockPreset(spec, store.clockConfig, clockPreset.value))
  if (!clockReady.value) store.notify('请在时钟树解锁相关节点后再应用 BLE 时钟预设', 'warning')
}

/** GAP 设备名硬上限（GAP_DEVICE_NAME_LEN / 模板 BLE_NAME_MAX_BYTES）。 */
const BLE_GAP_NAME_MAX = 248

const nameBytes = computed(() => new TextEncoder().encode(store.ble.deviceName ?? '').length)
const nameBudget = computed(() => BLE_NAME_BUDGET[store.ble.role])
const nameTooLong = computed(
  () => nameBytes.value > nameBudget.value || nameBytes.value > BLE_GAP_NAME_MAX,
)

const ROLE_DESC: Record<string, string> = {
  peripheral: '可连接从机：广播 + 简单 GATT 服务（read/notify + write）',
  // M19.5：broadcaster/observer 仅为兼容旧工程保留可编辑，尚未接入 wchble 导出
  broadcaster: '只广播不连接；仅保留配置，当前导出仅 peripheral + LSE',
  observer: '只扫描不连接；仅保留配置，当前导出仅 peripheral + LSE',
}

const roleOptions = computed(() =>
  (cap.value?.roles ?? []).map((role) => ({
    value: role as BleConfig['role'],
    label: role,
    desc: ROLE_DESC[role] ?? '',
  })),
)
const roleDesc = computed(() => roleOptions.value.find((o) => o.value === store.ble.role)?.desc ?? '')

/** M19.5：BLE 仅在芯片默认 HAL 后端（如 ch5xx-hal）可用；legacy 后端可关不可新开。 */
const halReady = computed(() => store.effectiveHalBackend === store.deviceData.chip.halBackend)

const { macOptions, macSource, macDesc, macDraft, uuidDraft, commitMac, commitUuid } = useBleFields()

const docUrl = computed(() => store.deviceData.chip.docUrl || 'https://www.wch.cn/')

function setEnabled(v: boolean) {
  // M19.5：不再强制开启 embassy（wchble 生成用协作轮询，运行时偏好独立保留）。
  store.setFeatures({ ble: v })
  if (store.features.ble !== v) return // store 守卫拒绝（legacy HAL 新开），已提示
  store.notify(
    v
      ? 'BLE 已启用：会占用 BLEB/BLEL 中断与 32K 低频域；PA10/PA11 保留给 LSE'
      : 'BLE 已停用：导出将移除 BLE 生成物，其余外设保持不变',
    v ? 'warning' : 'info',
  )
}

function setRole(role: BleConfig['role']) {
  store.setBle({ role })
}
function setName(name: string) {
  store.setBle({ deviceName: name })
}
function setAdvInterval(v: number | undefined) {
  if (typeof v === 'number' && Number.isFinite(v)) store.setBle({ advIntervalMs: v })
}
function setScanMs(v: number | undefined) {
  if (typeof v === 'number' && Number.isFinite(v)) store.setBle({ scanMs: v })
}
function setActiveScan(v: boolean) {
  store.setBle({ activeScan: v })
}
function setClock32k(v: 'lse' | 'lsi') {
  store.setBle({ clock32k: v })
}

</script>

<template>
  <div class="ws-view ble-ws">
    <WorkspaceHeader
      :category="cap?.category ?? 'Wireless'"
      :name="props.id"
      :doc-url="docUrl"
      @back="store.closePeripheral()"
    >
      <StatusBadge :active="active" />
      <el-tag size="small" type="info">片上外设 · 无 AF 引脚</el-tag>
      <template #actions>
        <el-button v-if="active" type="danger" plain size="small" @click="setEnabled(false)">
          Deactivate
        </el-button>
      </template>
    </WorkspaceHeader>

    <div v-if="!cap" class="ble-missing">
      <el-alert type="error" :closable="false" title="该芯片未声明 BLE 能力" />
    </div>

    <div v-else class="ble-body">
      <div v-if="!active" class="ble-activation">
        <el-alert
          type="info"
          :closable="false"
          title="BLE Not Configured"
          description="启用后使用 wchble + Trouble 协作轮询运行时，并占用 BLEB/BLEL 中断与 32K 低频域。"
        />
        <el-alert
          v-if="!halReady"
          type="warning"
          :closable="false"
          :title="`BLE 需要 ${store.deviceData.chip.halBackend} 后端`"
          :description="`当前 HAL 后端为 ${store.effectiveHalBackend}（legacy），不支持 BLE。请在 Project settings → Runtime 切换 HAL 后端后再启用（不会自动切换）。`"
        />
        <el-button type="primary" :disabled="!halReady" @click="setEnabled(true)">Enable BLE</el-button>
      </div>

      <template v-else>
        <el-alert
          v-if="!halReady"
          type="warning"
          :closable="false"
          title="当前 HAL 后端不支持 BLE 导出"
          :description="`历史配置已保留；${store.effectiveHalBackend}（legacy）的 BLE 导出被阻塞。请切换到 ${store.deviceData.chip.halBackend} 后端，或关闭 BLE。`"
        />
        <section class="ble-card">
          <h3 class="ble-card-title">GAP</h3>
          <div class="ble-rows">
            <div class="ble-row">
              <div class="ble-label">角色</div>
              <div class="ble-value">
                <el-radio-group :model-value="store.ble.role" size="small" @change="setRole($event as BleConfig['role'])">
                  <el-radio-button v-for="opt in roleOptions" :key="opt.value" :value="opt.value">
                    {{ opt.label }}
                  </el-radio-button>
                </el-radio-group>
                <span class="ble-note" :class="{ 'ble-warn': store.ble.role !== 'peripheral' }">{{ roleDesc }}</span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">设备名</div>
              <div class="ble-value">
                <el-input
                  :model-value="store.ble.deviceName"
                  size="small"
                  style="width: 240px"
                  placeholder="CH582M"
                  @input="setName($event)"
                />
                <span class="ble-note" :class="{ 'ble-warn': nameTooLong }">
                  UTF-8 {{ nameBytes }} 字节（{{ store.ble.role }} 上限 {{ nameBudget }} 字节；GAP 上限
                  {{ BLE_GAP_NAME_MAX }}）
                </span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">广播间隔</div>
              <div class="ble-value">
                <el-input-number
                  :model-value="store.ble.advIntervalMs"
                  size="small"
                  :min="20"
                  :max="10240"
                  :step="10"
                  @change="setAdvInterval($event)"
                />
                <span class="ble-note">ms（生成换算 0.625ms 单位）</span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">32K 时钟源</div>
              <div class="ble-value">
                <el-radio-group :model-value="store.ble.clock32k ?? 'lse'" size="small" @change="setClock32k($event as 'lse' | 'lsi')">
                  <el-radio-button value="lse">LSE 外部晶振</el-radio-button>
                  <el-radio-button value="lsi">LSI 内部</el-radio-button>
                </el-radio-group>
                <span class="ble-note" :class="{ 'ble-warn': (store.ble.clock32k ?? 'lse') === 'lsi' }">
                  {{ (store.ble.clock32k ?? 'lse') === 'lse'
                    ? '缺省：32.768kHz 晶振；PA10/PA11 保留'
                    : '仅保留配置，当前导出仅 peripheral + LSE；请选 LSE' }}
                </span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">MAC 来源</div>
              <div class="ble-value">
                <el-select
                  v-model="macSource"
                  size="small"
                  style="width: 190px"
                >
                  <el-option v-for="opt in macOptions" :key="opt.value" :label="opt.label" :value="opt.value" />
                </el-select>
                <span class="ble-note">{{ macDesc }}</span>
                <el-input
                  v-if="macSource === 'custom'"
                  v-model="macDraft"
                  size="small"
                  style="width: 200px"
                  placeholder="C2:11:22:33:44:55"
                  aria-label="自定义 MAC"
                  @blur="commitMac" @keyup.enter="commitMac"
                />
              </div>
            </div>
            <div v-if="store.ble.role === 'peripheral'" class="ble-row">
              <div class="ble-label">GATT UUID16</div>
              <div class="ble-value">
                <div class="ble-uuid-field">
                  <span class="ble-note">服务</span>
                  <el-input v-model="uuidDraft.serviceUuid16" aria-label="服务 UUID16" size="small" style="width: 96px" @blur="commitUuid('serviceUuid16')" @keyup.enter="commitUuid('serviceUuid16')" />
                </div>
                <div class="ble-uuid-field">
                  <span class="ble-note">notify</span>
                  <el-input v-model="uuidDraft.notifyUuid16" aria-label="Notify UUID16" size="small" style="width: 96px" @blur="commitUuid('notifyUuid16')" @keyup.enter="commitUuid('notifyUuid16')" />
                </div>
                <div class="ble-uuid-field">
                  <span class="ble-note">write</span>
                  <el-input v-model="uuidDraft.writeUuid16" aria-label="Write UUID16" size="small" style="width: 96px" @blur="commitUuid('writeUuid16')" @keyup.enter="commitUuid('writeUuid16')" />
                </div>
              </div>
            </div>
            <div v-if="store.ble.role === 'observer'" class="ble-row">
              <div class="ble-label">扫描</div>
              <div class="ble-value">
                <el-input-number
                  :model-value="store.ble.scanMs"
                  size="small"
                  :min="1"
                  :max="10240"
                  :step="100"
                  @change="setScanMs($event)"
                />
                <span class="ble-note">ms 扫描窗口</span>
                <el-checkbox :model-value="store.ble.activeScan" size="small" @change="setActiveScan($event === true)">
                  主动扫描
                </el-checkbox>
              </div>
            </div>
          </div>
        </section>

        <section class="ble-card">
          <h3 class="ble-card-title">资源与前置条件</h3>
          <div class="ble-rows">
            <div class="ble-row">
              <div class="ble-label">协议栈</div>
              <div class="ble-value">
                <el-tag size="small" type="success">wchble + Trouble（唯一栈，无 blob）</el-tag>
                <span class="ble-note">随 {{ store.deviceData.chip.halBackend }} 后端导出；不链接任何 WCH BLE 二进制</span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">中断</div>
              <div class="ble-value">
                <code v-for="irq in cap.interrupts" :key="irq" class="ble-res">{{ irq }}</code>
                <span class="ble-note">BLE 启用时不可禁用（NVIC 面板中的同名项）</span>
              </div>
            </div>
            <div v-if="cap.timers?.length" class="ble-row">
              <div class="ble-label">LLE 计时器</div>
              <div class="ble-value">
                <code v-for="t in cap.timers" :key="t" class="ble-res">{{ t }}</code>
                <span class="ble-note">协议栈内部占用，不对应用户 TMR 外设</span>
              </div>
            </div>
            <div v-if="cap.console" class="ble-row">
              <div class="ble-label">诊断控制台</div>
              <div class="ble-value">
                <code class="ble-res">{{ cap.console.peripheral }}</code>
                <code class="ble-res">{{ cap.console.pin }}</code>
                <span class="ble-note">BLE 启用时由控制台占用</span>
              </div>
            </div>
            <div class="ble-row">
              <div class="ble-label">前置条件</div>
              <div class="ble-value">
                <el-tag v-if="cap.requires?.lse" size="small">LSE 32.768kHz</el-tag>
                <el-tag v-if="clockPreset" size="small" :type="clockReady ? 'info' : 'warning'">
                  {{ clockPreset.label }}
                </el-tag>
                <el-button v-if="clockPreset && !clockReady" size="small" @click="applyBleClock">
                  应用 BLE 时钟预设
                </el-button>
                <span class="ble-note">PA10/PA11 保留给 LSE，禁止再分配</span>
              </div>
            </div>
            <div v-if="cap.notes" class="ble-row">
              <div class="ble-label">说明</div>
              <div class="ble-value"><span class="ble-note">{{ cap.notes }}</span></div>
            </div>
          </div>
          <div class="ble-actions">
            <el-button size="small" :icon="Setting" @click="store.setView('project-settings')">
              Open Project Settings · BLE
            </el-button>
          </div>
        </section>
      </template>
    </div>
  </div>
</template>

<style scoped>
.ble-uuid-field {
  display: inline-flex;
  align-items: center;
  gap: 6px;
}
.ble-ws {
  flex: 1;
  min-width: 0;
  background: var(--mx-bg);
  display: flex;
  flex-direction: column;
  min-height: 0;
}
.ble-body {
  flex: 1;
  overflow-y: auto;
  padding: 18px 22px 28px;
  display: flex;
  flex-direction: column;
  gap: 14px;
}
.ble-activation {
  display: flex;
  flex-direction: column;
  gap: 14px;
  max-width: 760px;
}
.ble-card {
  background: var(--mx-surface);
  border: 1px solid var(--mx-border);
  border-radius: 10px;
  padding: 14px 16px 8px;
}
.ble-card-title {
  margin: 0 0 10px;
  font-size: var(--mx-fz-body);
  font-weight: 600;
  color: var(--mx-text);
}
.ble-rows {
  display: flex;
  flex-direction: column;
}
.ble-row {
  display: grid;
  grid-template-columns: 140px minmax(0, 1fr);
  gap: 10px;
  align-items: start;
  padding: 8px 0;
  border-top: 1px solid var(--mx-border);
}
.ble-row:first-child {
  border-top: none;
}
.ble-label {
  font-size: var(--mx-fz-body);
  color: var(--mx-text-secondary);
  padding-top: 2px;
}
.ble-value {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
  font-size: var(--mx-fz-body);
  color: var(--mx-text);
}
.ble-note {
  font-size: 11px;
  color: var(--mx-text-muted);
  line-height: 1.5;
}
.ble-warn {
  color: var(--mx-danger, #c45656);
}
.ble-res {
  font-family: var(--mx-font-mono);
  font-size: 11px;
  background: var(--mx-surface-alt, #f5f6f8);
  border: 1px solid var(--mx-border);
  border-radius: 4px;
  padding: 1px 6px;
}
.ble-actions {
  padding: 10px 0 6px;
}
.ble-missing {
  padding: 18px 22px;
}
</style>