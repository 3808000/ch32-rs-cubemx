// HAL 的 CH4 没有互补输出。每组共用一个比较寄存器，CHxN 不单独配置占空比。
export const complementaryChannels = [
  { channel: 1, name: 'CH1', main: 'ch1', complementary: 'ch1n', duty: 'dutyPercent' },
  { channel: 2, name: 'CH2', main: 'ch2', complementary: 'ch2n', duty: 'duty2Percent' },
  { channel: 3, name: 'CH3', main: 'ch3', complementary: 'ch3n', duty: 'duty3Percent' },
] as const

export function selectedPairs(value: unknown) {
  const names = typeof value === 'string' ? value.split('+') : ['CH1']
  return complementaryChannels.filter(c => names.includes(c.name))
}
