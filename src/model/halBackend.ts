import type { DeviceData, ProjectConfig } from '@/model/types'

/** 单核 ch32-hal 生成工程使用的 Embassy 定时器时基。 */
export const CH32_EMBASSY_TIME_DRIVER = 'TIM2'

/**
 * 生效 HAL 后端：显式选择优先，缺省按芯片声明解析。
 * 不做旧值兼容改写：显式未知值（含已退役 ch58x-hal）原样返回，
 * 由代码生成现有错误（TARGET_FEATURE_UNSUPPORTED）阻止导出。
 */
export function resolveHalBackend(config: Pick<ProjectConfig, 'halBackend'>, data: Pick<DeviceData, 'chip'>): string {
  if (typeof config.halBackend === 'string' && config.halBackend !== '') return config.halBackend
  return data.chip.halBackend ?? 'ch32-hal'
}
