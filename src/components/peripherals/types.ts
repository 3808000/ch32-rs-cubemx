// 外设卡片子组件共用的视图模型类型（仅 UI 层，不扩展数据层契约）。
export interface RemapOption {
  value: number
  label: string
}

/** Remap 引脚状态行：缺失（ok=false）标黄 */
export interface PinStatusRow {
  label: string
  pin: string | null
  ok: boolean
}

/** ADC 通道分配行：assignedPin 为空表示未分配 */
export interface AdcChannelRow {
  channel: string
  pin: string
  assignedPin: string | null
}

/** 仅展示实例（定时器等）的信号映射行 */
export interface DisplaySignalRow {
  signal: string
  list: { pin: string; remap: number }[]
}

/** 只读运行读数行（实际频率 / 占空比 / 时钟域等，值由 model.peripheralReadouts 给出） */
export interface ReadoutRow {
  label: string
  value: string
}
/** PeripheralConfigCard 通过 defineExpose 暴露的激活/停用 API（供工作区页头调用）。 */
export interface PeripheralConfigCardApi {
  activate(modeId?: string): Promise<void>
  /** confirmEachPin=false 供已自带确认对话框的工作区使用，避免逐引脚重复确认。 */
  deactivate(releasePins?: boolean, confirmEachPin?: boolean): Promise<void>
  setActive(active: boolean): Promise<void>
}
