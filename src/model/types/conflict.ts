// 冲突检查结果类型：等级 / 规则代码 / 单条冲突。

export type ConflictLevel = 'error' | 'warning'

export type ConflictCode =
  | 'PROJECT_CONFIG_INVALID'
  | 'UNKNOWN_PIN'
  | 'DUPLICATE_PIN'
  | 'PIN_NOT_CONFIGURABLE'
  | 'SPECIAL_PIN_LOCKED'
  | 'SPECIAL_PIN_OSC'
  | 'EXTI_ON_NON_INPUT'
  | 'EXTI_LINE_CONFLICT'
  | 'DUPLICATE_LABEL'
  // 命名：前缀/标签规范化或关键字转义（warning，生成器已产出合法标识符）
  | 'RUST_IDENT_INVALID'
  | 'AF_SIGNAL_DUPLICATE'
  | 'ANALOG_DUPLICATE'
  | 'USART_RX_MISSING'
  | 'USART_TX_MISSING'
  | 'PERIPHERAL_CLOCK_INVALID'
  | 'REMAP_MISMATCH'
  | 'REMAP_UNDEFINED'
  | 'PIN_CONSUMED_TWICE'
  | 'CLOCK_PRESET_UNAVAILABLE'
  | 'CLOCK_DISPLAY_ONLY_SOURCE'
  // M17 ch5xx-hal：HAL configure/timing 会返回 Err 的档，生成期诚实报错防 runtime panic
  | 'BAUDRATE_UNREPRESENTABLE'
  | 'SPI_MODE_UNSUPPORTED'
  | 'SPI_FREQUENCY_UNREPRESENTABLE'
  | 'SPI_HALFDUPLEX_UNSUPPORTED'
  | 'I2C_CLOCK_OUT_OF_RANGE'
  | 'TARGET_FEATURE_UNSUPPORTED'
  | 'SRAM_BUDGET_EXCEEDED'
  | 'DMA_CHANNEL_CONFLICT'
  | 'IRQ_UNKNOWN'
  | 'IRQ_PRIORITY_DUPLICATE'
  | 'IRQ_EMBASSY_NOT_ENABLED'
  | 'RESERVED_PIN_IN_USE'
  | 'HAL_PIN_UNSUPPORTED'
  | 'BLE_LSE_PIN_IN_USE'
  | 'BLE_ADC_SHARED'
  | 'BLE_LOG_SERIAL_UNAVAILABLE'
  | 'BLE_NAME_TOO_LONG'
  | 'BLE_MAC_INVALID'
  | 'BLE_ROLE_UNSUPPORTED'
  | 'BLE_IRQ_DISABLED'
  | 'BLE_SYSCLK_UNSUPPORTED'
  | 'BLE_CONSOLE_IN_USE'
  | 'BLE_CLOCK_UNSUPPORTED'
  | 'BLE_BACKEND_UNSUPPORTED'
  // M20.3：片内实例参数非法（类型/整数/边界/枚举），GUI 与 generateProject 共用
  | 'PERIPHERAL_PARAM_INVALID'
  | 'PERIPHERAL_DRIVER_UNSUPPORTED'
  | 'TIMER_RUNTIME_CONFLICT'
  | 'TIMER_IRQ_REQUIRED'
  | 'TIMER_MODE_CONFLICT'
  // M21：RCC MCO 时钟输出（源在当前时钟配置下不可用 / 超出引脚名义上限）。
  // 不用 PERIPHERAL_CLOCK_INVALID：preflight 认为该码已由 validateClock 覆盖而跳过，
  // MCO 的源可用性是外设配置与时钟配置的交叉约束，必须进 Problems/Preflight。
  | 'MCO_SOURCE_UNAVAILABLE'
  | 'MCO_RATE_EXCEEDED'

export interface Conflict {
  code: ConflictCode
  level: ConflictLevel
  message: string
  pins?: string[]
  peripheral?: string
  /** M20.3：非法参数键（PERIPHERAL_PARAM_INVALID 关联）。 */
  parameter?: string
}
