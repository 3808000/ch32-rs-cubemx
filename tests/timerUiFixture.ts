import { createPinia } from 'pinia'
import { createSSRApp, h, type SetupContext } from 'vue'
import { useProjectStore } from '@/controllers/project'

/** 轻量 DOM 桩：SSR 下渲染为普通标签，选项/插槽内容仍可见。 */
function stub(tag: string) {
  return {
    inheritAttrs: false,
    setup(_props: unknown, { slots, attrs }: SetupContext & { attrs: Record<string, unknown> }) {
      return () => h(tag, attrs, slots.default ? slots.default() : [])
    },
  }
}

export type ElementStubApi = {
  /** 触发已捕获的模式按钮（aria-pressed）。 */
  (label: string): Promise<void>
  /** 触发参数/Remap 下拉变更：按控件 id、aria-label 或 class 片段查找。 */
  select: (target: string, value: string | number | boolean) => Promise<void>
}

export function stubElement(app: ReturnType<typeof createSSRApp>): ElementStubApi {
  const buttons = new Map<string, () => Promise<void>>()
  const selects = new Map<string, (value: string | number | boolean) => unknown>()
  app.component('el-button', {
    setup(_: unknown, { attrs, slots }: SetupContext) {
      return () => {
        const content = slots.default?.()
        if ('aria-pressed' in attrs) buttons.set(String(content?.[0].children), attrs.onClick as () => Promise<void>)
        return h('button', attrs, content)
      }
    },
  })
  app.component('el-select', {
    inheritAttrs: false,
    setup(_: unknown, { attrs, slots }: SetupContext) {
      return () => {
        const change = attrs.onChange as ((value: string | number | boolean) => unknown) | undefined
        const keys = [
          attrs.id,
          attrs['aria-label'],
          ...String(attrs.class ?? '').split(/\s+/).filter(Boolean).map(token => `.${token}`),
        ].filter((key): key is string => typeof key === 'string' && key.length > 0)
        for (const key of keys) {
          if (change) selects.set(key, change)
          else selects.delete(key)
        }
        return h('el-select', attrs, slots.default ? slots.default() : [])
      }
    },
  })
  for (const tag of [
    'el-input', 'el-option', 'el-switch', 'el-input-number',
    'el-alert', 'el-tag', 'el-button-group', 'el-radio-group', 'el-radio', 'el-dialog', 'el-icon',
  ]) app.component(tag, stub(tag))
  const api = ((label: string) => buttons.get(label)!()) as ElementStubApi
  api.select = async (target: string, value: string | number | boolean) => {
    const change = selects.get(target)
    if (!change) throw new Error(`未捕获下拉控件：${target}`)
    await change(value)
  }
  return api
}

export function setupStore() {
  const pinia = createPinia()
  const store = useProjectStore(pinia)
  store.switchDevice('CH32V203C8T6')
  return { pinia, store }
}
