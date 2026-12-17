// 片内外设驱动及其导出所需能力，器件校验与生成器共用。
export const ON_CHIP_DRIVERS = {
  iwdg: { requiresGeneratedClock: false },
  timer: { requiresGeneratedClock: true },
  mco: { requiresGeneratedClock: true },
} as const

export type OnChipDriver = keyof typeof ON_CHIP_DRIVERS

export function isOnChipDriver(value: unknown): value is OnChipDriver {
  return typeof value === 'string' && Object.hasOwn(ON_CHIP_DRIVERS, value)
}
