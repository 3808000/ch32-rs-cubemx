import { computed, reactive, ref, watch } from 'vue'
import { useProjectStore } from '@/controllers/project'
import { DEFAULT_WCHBLE_ADDRESS } from '@/model/types/project'

const uuidFields = ['serviceUuid16', 'notifyUuid16', 'writeUuid16'] as const
type UuidField = (typeof uuidFields)[number]

const macOptions = [
  { value: 'default', label: '固定测试地址', desc: `${DEFAULT_WCHBLE_ADDRESS}，多板使用时请各自指定地址` },
  { value: 'custom', label: '自定义', desc: '静态随机地址，按人读顺序输入六段十六进制' },
] as const

function formatUuid(value: number): string {
  return `0x${value.toString(16).toUpperCase().padStart(4, '0')}`
}

export function useBleFields() {
  const store = useProjectStore()
  const macSource = computed<'default' | 'custom'>({
    get: () => store.ble.macSource === 'custom' ? 'custom' : 'default',
    set: (value) => store.setBle({ macSource: value }),
  })
  const macDesc = computed(() => macOptions.find((option) => option.value === macSource.value)?.desc)
  const macDraft = ref('')
  const uuidDraft = reactive({ serviceUuid16: '', notifyUuid16: '', writeUuid16: '' })

  watch(() => store.ble.mac, (value) => { macDraft.value = value ?? '' }, { immediate: true })
  for (const field of uuidFields) {
    watch(() => store.ble[field], (value) => { uuidDraft[field] = formatUuid(value) }, { immediate: true })
  }

  function commitMac() {
    const address = macDraft.value.trim().toUpperCase().replaceAll('-', ':')
    macDraft.value = address
    if (address !== (store.ble.mac ?? '')) store.setBle({ mac: address })
  }

  function commitUuid(field: UuidField) {
    const text = uuidDraft[field].trim()
    if (!/^(?:0x)?[0-9a-f]{1,4}$/i.test(text)) {
      store.notify(`UUID16 非法：${text}，请输入 1–4 位十六进制数字`, 'warning')
      uuidDraft[field] = formatUuid(store.ble[field])
      return
    }
    const value = Number.parseInt(text.replace(/^0x/i, ''), 16)
    uuidDraft[field] = formatUuid(value)
    if (value !== store.ble[field]) store.setBle({ [field]: value })
  }

  return { macOptions, macSource, macDesc, macDraft, uuidDraft, commitMac, commitUuid }
}
