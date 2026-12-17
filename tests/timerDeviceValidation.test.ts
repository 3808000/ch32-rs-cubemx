// M21.3 定时器器件数据校验：driver=timer 的 update 模式 / updateIrq / 参数与时钟域。
import { describe, expect, it } from 'vitest'
import { validateTimerOnChip } from '../scripts/timer-device-validation'

type TimerFixture = Record<string, unknown>
type InterruptFixture = { chip?: string; irqs: { name: string; number: number }[] }

const interrupts: InterruptFixture = {
  chip: 'CH32V203C8T6',
  irqs: [{ name: 'TIM2', number: 44 }],
}

const timer = (): TimerFixture => ({
  id: 'TIM2',
  driver: 'timer',
  categoryKey: 'timers',
  clockSource: 'APB1_TIMER',
  timerBits: 16,
  coreRoles: ['ch1'],
  remaps: [{ remap: 0, roles: { ch1: 'PA0' } }],
  updateIrq: 'TIM2',
  modes: [
    { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
    { id: 'update', label: 'Update interrupt', pins: [], params: ['frequencyHz'] },
  ],
  params: {
    frequencyHz: { kind: 'number', integer: true, label: '频率 (Hz)', default: 1000, min: 1 },
    dutyPercent: { kind: 'number', label: '占空比 (%)', default: 25, min: 0, max: 100 },
  },
})

function messages(over: TimerFixture = {}, irqs: InterruptFixture = interrupts): string[] {
  return validateTimerOnChip({ ...timer(), ...over }, { interrupts: irqs })
}

function expectAnyError(over: TimerFixture, pattern: RegExp, irqs: InterruptFixture = interrupts): void {
  const out = messages(over, irqs)
  expect(out.length, `应报错：${JSON.stringify(over)}`).toBeGreaterThan(0)
  expect(out.join('\n')).toMatch(pattern)
}

describe('timer 器件数据校验：合法基线', () => {
  it('V203 TIM2 契约（pwm + update + updateIrq=TIM2）零错误', () => {
    expect(messages()).toEqual([])
  })

  it('非 timer 驱动不参与本校验', () => {
    expect(messages({ driver: 'pwm' })).toEqual([])
    expect(validateTimerOnChip({ id: 'RCC', driver: 'mco' }, { interrupts })).toEqual([])
  })

  it('APB2_TIMER 同样合法；updateIrq 按规范键匹配（大小写/空白宽松）', () => {
    expect(messages({ clockSource: 'APB2_TIMER' })).toEqual([])
    expect(messages({ updateIrq: 'tim2' })).toEqual([])
    expect(messages({ updateIrq: ' Tim2 ' })).toEqual([])
    expect(messages({ updateIrq: 'TIM2' }, { irqs: [{ name: 'tim2', number: 44 }] })).toEqual([])
  })
})

describe('timer 器件数据校验：update 模式与 updateIrq', () => {
  it('update 模式必须 pins: []', () => {
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] }, { id: 'update', label: 'Update', pins: ['ch1'], params: ['frequencyHz'] }] },
      /update.*(pins|引脚)/i,
    )
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] }, { id: 'update', label: 'Update', params: ['frequencyHz'] }] },
      /update.*(pins|引脚)/i,
    )
  })

  it('缺少 update 模式 → 报错', () => {
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] }] },
      /update/i,
    )
  })

  it('updateIrq 缺失 / 非字符串 / 不在中断表 → 报错', () => {
    expectAnyError({ updateIrq: undefined }, /updateIrq/i)
    expectAnyError({ updateIrq: 44 }, /updateIrq/i)
    expectAnyError({ updateIrq: 'TIM9' }, /updateIrq.*TIM9|TIM9.*中断/i)
    expectAnyError({ updateIrq: 'TIM2' }, /updateIrq|中断/i, { irqs: [{ name: 'TIM1_UP', number: 43 }] })
  })

  it('update 模式必须在 oc.params 内声明 frequencyHz', () => {
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] }, { id: 'update', label: 'Update', pins: [], params: ['frequencyHz', 'missing'] }] },
      /missing|params/i,
    )
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] }, { id: 'update', label: 'Update', pins: [], params: ['dutyPercent'] }] },
      /frequencyHz/i,
    )
  })
})

describe('timer 器件数据校验：PWM 默认与角色', () => {
  it('PWM 必须是默认（首）模式且保留 ch1', () => {
    expectAnyError(
      {
        modes: [
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
        ],
      },
      /pwm|默认/i,
    )
    expectAnyError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: [], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
        ],
      },
      /ch1/i,
    )
    expectAnyError(
      { modes: [{ id: 'pwm', label: 'PWM', pins: ['ch2'], params: ['frequencyHz', 'dutyPercent'] }, { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] }] },
      /ch1|ch2/i,
    )
  })

  it('模式 pins 角色必须在 remaps 角色表内，coreRoles 含 ch1', () => {
    expectAnyError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1', 'ch2'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
        ],
      },
      /ch2/i,
    )
    expectAnyError({ coreRoles: [] }, /coreRoles|ch1/i)
    expectAnyError({ remaps: [] }, /remap|ch1/i)
  })

  it('模式 id 重复 / 缺 label / params 非字符串数组 → 报错', () => {
    expectAnyError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'pwm', label: 'dup', pins: ['ch1'], params: ['frequencyHz'] },
        ],
      },
      /id|重复|update/i,
    )
    expectAnyError(
      {
        modes: [
          { id: 'pwm', label: '', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
        ],
      },
      /label/i,
    )
    expectAnyError({ modes: 'pwm' }, /modes/i)
    expectAnyError({ modes: [] }, /modes/i)
  })
})

describe('timer 器件数据校验：频率参数 / timerBits / 时钟域', () => {
  it('frequencyHz 必须是正整数参数且默认值合法', () => {
    expectAnyError({ params: { ...(timer().params as object), frequencyHz: undefined } }, /frequencyHz/i)
    expectAnyError({ params: { ...(timer().params as object), frequencyHz: { kind: 'select', options: ['1k'], default: '1k' } } }, /frequencyHz/i)
    expectAnyError({ params: { ...(timer().params as object), frequencyHz: { kind: 'number', integer: true, default: 0, min: 1 } } }, /frequencyHz/i)
    expectAnyError({ params: { ...(timer().params as object), frequencyHz: { kind: 'number', integer: true, default: 1000.5, min: 1 } } }, /frequencyHz/i)
    expectAnyError({ params: { ...(timer().params as object), dutyPercent: undefined } }, /dutyPercent/i)
  })

  it('timerBits 缺省按 16 位允许，其它值拒绝', () => {
    expect(messages({ timerBits: undefined })).toEqual([])
    expectAnyError({ timerBits: 8 }, /timerBits/i)
    expectAnyError({ timerBits: 24 }, /timerBits/i)
    expect(messages({ timerBits: 32 })).toEqual([])
  })

  it('时钟域必须是派生定时器域', () => {
    expectAnyError({ clockSource: undefined }, /clockSource|时钟域/i)
    expectAnyError({ clockSource: 'LSI' }, /clockSource|时钟域/i)
    expectAnyError({ clockSource: 'HCLK' }, /clockSource|时钟域/i)
  })
})

const encoderParams = {
  ...(timer().params as Record<string, unknown>),
  encoderPull: { kind: 'select', label: '编码器上拉', options: ['None', 'Up', 'Down'], default: 'None' },
  encoderFilter: { kind: 'number', integer: true, label: '编码器滤波', default: 0, min: 0, max: 15 },
}

const encoderTimer = (over: TimerFixture = {}): TimerFixture => ({
  ...timer(),
  remaps: [{ remap: 0, roles: { ch1: 'PA0', ch2: 'PA1' } }],
  modes: [
    { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
    { id: 'update', label: 'Update interrupt', pins: [], params: ['frequencyHz'] },
    { id: 'encoder', label: 'Encoder', pins: ['ch1', 'ch2'], params: ['encoderPull', 'encoderFilter'] },
  ],
  params: encoderParams,
  ...over,
})

function encoderErrors(over: TimerFixture = {}): string[] {
  return validateTimerOnChip(encoderTimer(over), { interrupts })
}

function expectEncoderError(over: TimerFixture, pattern: RegExp): void {
  const out = encoderErrors(over)
  expect(out.length, `应报错：${JSON.stringify(over)}`).toBeGreaterThan(0)
  expect(out.join('\n')).toMatch(pattern)
}

describe('timer 器件数据校验：encoder 可选模式', () => {
  it('V203 TIM2 增加 encoder 声明后零错误；无 encoder 的旧 timer 仍合法', () => {
    expect(encoderErrors()).toEqual([])
    // 兼容没有 encoder 的 timer（基线 fixture 无 encoder / ch2）
    expect(messages()).toEqual([])
  })

  it('拒绝未支持的 timer 模式（不能静默走 PWM）', () => {
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'capture', label: 'Capture', pins: [], params: ['frequencyHz'] },
        ],
      },
      /不支持.*capture|capture.*不支持/i,
    )
  })

  it('encoder 必须 pins 为 [ch1, ch2] 且两路位于同一 remap 行、不同引脚', () => {
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'encoder', label: 'Encoder', pins: ['ch1'], params: ['encoderPull', 'encoderFilter'] },
        ],
      },
      /encoder.*ch1|ch2/i,
    )
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'encoder', label: 'Encoder', pins: ['ch1', 'ch2'], params: ['encoderPull', 'encoderFilter'] },
        ],
        remaps: [
          { remap: 0, roles: { ch1: 'PA0' } },
          { remap: 1, roles: { ch2: 'PA1' } },
        ],
      },
      /同一|不同|remap/i,
    )
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'encoder', label: 'Encoder', pins: ['ch1', 'ch2'], params: ['encoderPull', 'encoderFilter'] },
        ],
        remaps: [{ remap: 0, roles: { ch1: 'PA0', ch2: 'PA0' } }],
      },
      /同一|不同|引脚/i,
    )
    expectEncoderError({ remaps: [{ remap: 0, roles: { ch1: 'PA0' } }] }, /ch2|remap/i)
  })

  it('即使首档完整，也不能提供缺少 B 相的 remap 选项', () => {
    expectEncoderError({ remaps: [
      { remap: 0, roles: { ch1: 'PA0', ch2: 'PA1' } },
      { remap: 1, roles: { ch1: 'PA15' } },
    ] }, /ch2/)
  })

  it('encoder 要求 16 位满量程', () => {
    expectEncoderError({ timerBits: 32 }, /16|timerBits/i)
  })

  it('encoder 模式参数仅按顺序声明 encoderPull / encoderFilter', () => {
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'encoder', label: 'Encoder', pins: ['ch1', 'ch2'], params: ['frequencyHz', 'dutyPercent'] },
        ],
      },
      /encoderPull|encoderFilter/i,
    )
    expectEncoderError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          { id: 'encoder', label: 'Encoder', pins: ['ch1', 'ch2'], params: ['encoderFilter', 'encoderPull'] },
        ],
      },
      /encoderPull|encoderFilter|顺序/i,
    )
  })

  it('encoderPull 枚举/默认值契约与 encoderFilter 整数范围/默认值', () => {
    expectEncoderError({ params: { ...encoderParams, encoderPull: undefined } }, /encoderPull/i)
    expectEncoderError(
      { params: { ...encoderParams, encoderPull: { kind: 'select', options: ['None', 'Up'], default: 'None' } } },
      /encoderPull|Down/i,
    )
    expectEncoderError(
      { params: { ...encoderParams, encoderPull: { kind: 'select', options: ['None', 'Up', 'Down'], default: 'Up' } } },
      /encoderPull.*None|默认|default/i,
    )
    expectEncoderError({ params: { ...encoderParams, encoderFilter: undefined } }, /encoderFilter/i)
    expectEncoderError(
      { params: { ...encoderParams, encoderFilter: { kind: 'number', label: 'x', default: 0, min: 0, max: 15 } } },
      /encoderFilter.*整数|integer/i,
    )
    expectEncoderError(
      { params: { ...encoderParams, encoderFilter: { kind: 'number', integer: true, label: 'x', default: 1, min: 0, max: 15 } } },
      /encoderFilter/i,
    )
    expectEncoderError(
      { params: { ...encoderParams, encoderFilter: { kind: 'number', integer: true, label: 'x', default: 0, min: 0, max: 16 } } },
      /encoderFilter|15/i,
    )
  })
})

const tim1Interrupts: InterruptFixture = {
  chip: 'CH32V203C8T6',
  irqs: [
    { name: 'TIM1_BRK', number: 40 },
    { name: 'TIM1_UP', number: 41 },
  ],
}

const complementaryRoles = ['ch1', 'ch1n', 'ch2', 'ch2n', 'ch3', 'ch3n']
const complementaryPairs = ['CH1', 'CH2', 'CH3', 'CH1+CH2', 'CH1+CH3', 'CH2+CH3', 'CH1+CH2+CH3']
const complementaryParams = {
  ...(timer().params as Record<string, unknown>),
  frequencyHz: { kind: 'number', integer: true, label: '频率 (Hz)', default: 20000, min: 1 },
  pairs: { kind: 'select', label: '互补通道对', options: complementaryPairs, default: 'CH1' },
  deadTimeNs: { kind: 'number', integer: true, label: '死区 (ns)', default: 500, min: 0 },
  dutyPercent: { kind: 'number', label: '占空比 CH1 (%)', default: 50, min: 0, max: 100 },
  duty2Percent: { kind: 'number', label: '占空比 CH2 (%)', default: 50, min: 0, max: 100 },
  duty3Percent: { kind: 'number', label: '占空比 CH3 (%)', default: 50, min: 0, max: 100 },
}

const tim1Timer = (over: TimerFixture = {}): TimerFixture => ({
  id: 'TIM1',
  driver: 'timer',
  categoryKey: 'timers',
  clockSource: 'APB2_TIMER',
  timerBits: 16,
  coreRoles: ['ch1'],
  remaps: [
    { remap: 0, roles: { ch1: 'PA8', ch1n: 'PB13', ch2: 'PA9', ch2n: 'PB14', ch3: 'PA10', ch3n: 'PB15' } },
    { remap: 1, roles: { ch1: 'PA8', ch1n: 'PA7', ch2: 'PA9', ch2n: 'PB0', ch3: 'PA10', ch3n: 'PB1' } },
  ],
  updateIrq: 'TIM1_UP',
  modes: [
    { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
    { id: 'update', label: 'Update interrupt', pins: [], params: ['frequencyHz'] },
    {
      id: 'complementary',
      label: 'Complementary PWM',
      pins: complementaryRoles,
      params: ['frequencyHz', 'pairs', 'deadTimeNs', 'dutyPercent', 'duty2Percent', 'duty3Percent'],
    },
  ],
  params: complementaryParams,
  ...over,
})

function complementaryErrors(over: TimerFixture = {}): string[] {
  return validateTimerOnChip(tim1Timer(over), { interrupts: tim1Interrupts })
}

function expectComplementaryError(over: TimerFixture, pattern: RegExp): void {
  const out = complementaryErrors(over)
  expect(out.length, `应报错：${JSON.stringify(over)}`).toBeGreaterThan(0)
  expect(out.join('\n')).toMatch(pattern)
}

describe('timer 器件数据校验：complementary 互补 PWM 模式', () => {
  it('V203 TIM1 契约（pwm + update + complementary + TIM1_UP）零错误', () => {
    expect(complementaryErrors()).toEqual([])
    expectComplementaryError({ timerBits: 32 }, /timerBits/)
  })

  it('complementary 必须 pins 全集 ch1/ch1n/ch2/ch2n/ch3/ch3n', () => {
    expectComplementaryError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          {
            id: 'complementary',
            label: 'Complementary PWM',
            pins: ['ch1', 'ch1n', 'ch2', 'ch2n', 'ch3'],
            params: ['frequencyHz', 'pairs', 'deadTimeNs', 'dutyPercent', 'duty2Percent', 'duty3Percent'],
          },
        ],
      },
      /ch3n|互补|六路/i,
    )
  })

  it('拒绝 remap 配对不全或同一引脚', () => {
    expectComplementaryError(
      {
        remaps: [
          { remap: 0, roles: { ch1: 'PA8', ch1n: 'PB13', ch2: 'PA9', ch2n: 'PB14', ch3: 'PA10', ch3n: 'PB15' } },
          { remap: 1, roles: { ch1: 'PA8', ch1n: 'PA7', ch2: 'PA9', ch2n: 'PB0', ch3: 'PA10' } },
        ],
      },
      /ch3n|配对|remap/i,
    )
    expectComplementaryError(
      {
        remaps: [
          { remap: 0, roles: { ch1: 'PA8', ch1n: 'PB13', ch2: 'PA9', ch2n: 'PB14', ch3: 'PA10', ch3n: 'PB15' } },
          { remap: 1, roles: { ch1: 'PA8', ch1n: 'PA8', ch2: 'PA9', ch2n: 'PB0', ch3: 'PA10', ch3n: 'PB1' } },
        ],
      },
      /不同|配对|remap/i,
    )
    expectComplementaryError(
      { remaps: [{ remap: 0, roles: { ch1: 'PA8', ch1n: 'PB13' } }] },
      /配对|remap/i,
    )
  })

  it('complementary 模式参数顺序契约，且拒绝缺少 duty2/duty3 等', () => {
    expectComplementaryError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          {
            id: 'complementary',
            label: 'Complementary PWM',
            pins: complementaryRoles,
            params: ['frequencyHz', 'pairs', 'deadTimeNs', 'dutyPercent', 'duty2Percent'],
          },
        ],
      },
      /duty3Percent|顺序|params/i,
    )
    expectComplementaryError(
      {
        modes: [
          { id: 'pwm', label: 'PWM', pins: ['ch1'], params: ['frequencyHz', 'dutyPercent'] },
          { id: 'update', label: 'Update', pins: [], params: ['frequencyHz'] },
          {
            id: 'complementary',
            label: 'Complementary PWM',
            pins: complementaryRoles,
            params: ['frequencyHz', 'pairs', 'deadTimeNs', 'dutyPercent', 'duty2Percent', 'duty3Percent'],
          },
        ],
        params: { ...complementaryParams, duty3Percent: undefined },
      },
      /duty3Percent/i,
    )
  })

  it('pairs 七种枚举 / 默认 CH1', () => {
    expectComplementaryError({ params: { ...complementaryParams, pairs: undefined } }, /pairs/i)
    expectComplementaryError(
      { params: { ...complementaryParams, pairs: { kind: 'select', options: complementaryPairs.slice(0, 6), default: 'CH1' } } },
      /pairs|CH1\+CH2\+CH3/i,
    )
    expectComplementaryError(
      { params: { ...complementaryParams, pairs: { kind: 'select', options: complementaryPairs, default: 'CH2' } } },
      /pairs.*CH1|默认|default/i,
    )
  })

  it('deadTimeNs 为非负整数；duty2Percent/duty3Percent 默认与范围合法', () => {
    expectComplementaryError({ params: { ...complementaryParams, deadTimeNs: undefined } }, /deadTimeNs/i)
    expectComplementaryError(
      { params: { ...complementaryParams, deadTimeNs: { kind: 'number', integer: true, label: 'x', default: -1, min: 0 } } },
      /deadTimeNs/i,
    )
    expectComplementaryError(
      { params: { ...complementaryParams, deadTimeNs: { kind: 'number', integer: true, label: 'x', default: 1.5, min: 0 } } },
      /deadTimeNs/i,
    )
    expectComplementaryError(
      { params: { ...complementaryParams, deadTimeNs: { kind: 'number', label: 'x', default: 500, min: 0 } } },
      /deadTimeNs.*整数|integer/i,
    )
    expectComplementaryError({ params: { ...complementaryParams, duty2Percent: undefined } }, /duty2Percent/i)
    expectComplementaryError(
      { params: { ...complementaryParams, duty2Percent: { kind: 'number', label: 'x', default: 101, min: 0, max: 100 } } },
      /duty2Percent/i,
    )
    expectComplementaryError(
      { params: { ...complementaryParams, duty3Percent: { kind: 'number', label: 'x', default: 50, min: 0, max: 101 } } },
      /duty3Percent/i,
    )
  })
})
