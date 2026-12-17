// 预览的逐文件选择只适用于用户看到的版本。即使两次计划都是 conflict，也不能沿用覆盖决定。
import type { ExportPlanEntry } from '@/model/types'
import { MANIFEST_PATH } from '@/model/codegen/manifest'
import type { DiskSnapshot } from './exportPlan'

function sameContent(a: string | Uint8Array | undefined, b: string | Uint8Array | undefined): boolean {
  if (a === b) return true
  if (a === undefined || b === undefined) return false
  const left = typeof a === 'string' ? new TextEncoder().encode(a) : a
  const right = typeof b === 'string' ? new TextEncoder().encode(b) : b
  return left.length === right.length && left.every((byte, index) => byte === right[index])
}

/** 只核对清单和两轮计划涉及的文件，目录内无关文件的变化不阻止导出。 */
export function changedExportPath(
  preview: DiskSnapshot,
  current: DiskSnapshot,
  oldPlan: ExportPlanEntry[],
  newPlan: ExportPlanEntry[],
): string | undefined {
  const paths = new Set([MANIFEST_PATH])
  for (const entry of [...oldPlan, ...newPlan]) paths.add(entry.path)
  for (const path of paths) {
    if (!sameContent(preview[path], current[path])) return path
  }
}
