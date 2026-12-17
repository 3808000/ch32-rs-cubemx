import type { DeviceData, ProjectConfig } from '@/model/types'
import { complementaryPwmReadouts } from './complementaryPwm'
import { encoderReadouts } from './encoder'
import { pwmReadouts } from './pwm'
import { timerUpdateReadouts } from './timerUpdate'
import { mcoReadouts } from './mco'

export function peripheralReadouts(config: ProjectConfig, data: DeviceData, id: string) {
  return [
    ...pwmReadouts(config, data, id),
    ...complementaryPwmReadouts(config, data, id),
    ...timerUpdateReadouts(config, data, id),
    ...encoderReadouts(config, data, id),
    ...mcoReadouts(config, data, id),
  ]
}
