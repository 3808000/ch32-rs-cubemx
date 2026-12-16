// 实例分类标签（视图层，卡片头/工作区页头共用）。
// 描述覆盖的实例直接取模型给出的 categoryLabel；仅展示实例（不在 peripherals.json 内，
// 如 TIM3）按 id 类别回退到既有标签，保持 M20 以前的展示不变。
import { categoryOfPeripheral } from '@/model/device'
import type { PeripheralDescriptor } from '@/model/peripherals/descriptor'

export function peripheralCategoryLabel(desc: PeripheralDescriptor | null, id: string): string {
  if (desc) return desc.categoryLabel
  const category = categoryOfPeripheral(id)
  if (category === 'timer') return 'Timers'
  if (category === 'other') return 'System'
  return category
}