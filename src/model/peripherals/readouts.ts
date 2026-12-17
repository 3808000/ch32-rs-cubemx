import type { DeviceData, ProjectConfig } from '@/model/types'
import { pwmReadouts } from './pwm'
import { mcoReadouts } from './mco'

export function peripheralReadouts(config: ProjectConfig, data: DeviceData, id: string) {
  return [...pwmReadouts(config, data, id), ...mcoReadouts(config, data, id)]
}
