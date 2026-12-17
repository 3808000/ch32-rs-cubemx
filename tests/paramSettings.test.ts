import { createSSRApp, h, type SetupContext } from 'vue'
import { renderToString } from '@vue/server-renderer'
import { expect, it } from 'vitest'
import ParamSettings from '@/components/peripherals/ParamSettings.vue'
import { getDeviceData } from '@/model/device'

it('I²C 下拉框传递数值型选项，避免把频率写成字符串', async () => {
  const spec = getDeviceData('CH32V203C8T6').peripherals.i2c[0].params.speed
  const values: unknown[] = []
  const app = createSSRApp(ParamSettings, {
    open: true, entries: [['speed', spec]], params: { speed: spec.default },
  })
  app.component('el-select', {
    setup(_: unknown, { attrs, slots }: SetupContext) {
      values.push(attrs['model-value'])
      return () => h('div', slots.default?.())
    },
  })
  app.component('el-option', {
    setup(_: unknown, { attrs }: SetupContext) {
      values.push(attrs.value)
      return () => h('span')
    },
  })
  app.component('el-input-number', { render: () => null })
  app.component('el-switch', { render: () => null })
  await renderToString(app)
  expect(values).toEqual([100000, 100000, 400000])
})
