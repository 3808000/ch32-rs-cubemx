// Rust 命名统一规则（纯领域函数，两后端 + 冲突规则共用）。
// 规则：展示标签与 Rust 标识符分离；标签为空/无法转换时回退引脚名；
// 前缀规范化；关键字追加下划线；最终重名按 _2/_3… 确定性去重。
import type { PinAssignment, ProjectConfig } from '@/model/types'

/** Rust 严格关键字 + 2018 关键字 + 保留字（字段名不可直接使用）。 */
const RUST_KEYWORDS = new Set([
  'as', 'async', 'await', 'break', 'const', 'continue', 'crate', 'dyn', 'else', 'enum', 'extern',
  'false', 'fn', 'for', 'if', 'impl', 'in', 'let', 'loop', 'match', 'mod', 'move', 'mut', 'pub',
  'ref', 'return', 'self', 'static', 'struct', 'super', 'trait', 'true', 'type', 'unsafe', 'use',
  'where', 'while',
  // 保留字（未启用也一并不生成，避免未来 edition 升级破坏导出）
  'abstract', 'become', 'box', 'do', 'final', 'macro', 'override', 'priv', 'typeof', 'unsized',
  'virtual', 'yield', 'try', 'union', 'gen',
])

export function isRustKeyword(ident: string): boolean {
  return RUST_KEYWORDS.has(ident)
}

/** 关键字/空串保护：关键字追加下划线（type → type_）。 */
export function escapeRustKeyword(ident: string): string {
  if (!ident) return ident
  return RUST_KEYWORDS.has(ident) ? `${ident}_` : ident
}

/** 任意文本 → snake_case 标识符（既有归一化规则不变）；无法转换时返回空串。 */
export function normalizeIdent(text: string): string {
  const s = String(text ?? '')
    .replace(/([a-z0-9])([A-Z])/g, '$1_$2')
    .replace(/[^A-Za-z0-9_]/g, '_')
    .replace(/_+/g, '_')
    .replace(/^_|_$/g, '')
    .toLowerCase()
  return /^[0-9]/.test(s) ? `_${s}` : s
}

/** 标签 → 合法 Rust 标识符（snake_case + 关键字转义）；空标签返回空串由调用方回退。 */
export function labelToIdent(label: string): string {
  return escapeRustKeyword(normalizeIdent(label))
}

/** 引脚名 → 小写标识符（PD6 → pd6）。 */
export function pinIdent(pin: string): string {
  return String(pin ?? '').toLowerCase()
}

/**
 * 工程命名前缀规范化：
 * - 已合法的 Rust 标识符前缀原样保留（不改变既有合法输出，保留大小写）；
 * - 含非法字符/数字开头时按 labelToIdent 规范化；无法转换则忽略前缀。
 */
export function sanitizePrefix(prefix: string | null | undefined): string {
  const raw = String(prefix ?? '').trim()
  if (!raw) return ''
  if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(raw)) return raw
  return normalizeIdent(raw)
}

/** 组合前缀 + 基础标识符，并对最终结果做关键字保护。 */
export function identWithPrefix(config: ProjectConfig, base: string): string {
  const prefix = sanitizePrefix(config.naming?.prefix)
  const ident = prefix ? `${prefix}_${base}` : base
  return escapeRustKeyword(ident)
}

/** 标签/引脚 → 未加前缀与关键字转义的基础标识符；空标签稳定回退引脚名。 */
export function pinBaseIdent(a: Pick<PinAssignment, 'pin' | 'label'>): string {
  const fromLabel = a.label ? normalizeIdent(a.label) : ''
  return fromLabel || pinIdent(a.pin)
}

/** 引脚最终字段名（未去重）：标签优先（空/非法回退引脚名）+ 前缀 + 关键字保护。 */
export function pinFieldIdent(config: ProjectConfig, a: Pick<PinAssignment, 'pin' | 'label'>): string {
  return identWithPrefix(config, pinBaseIdent(a))
}

/** 在已占用集合内为标识符生成确定性唯一名（base、base_2、base_3…）。 */
export function uniqueIdent(base: string, used: Set<string>): string {
  const safe = base || '_'
  if (!used.has(safe)) {
    used.add(safe)
    return safe
  }
  let n = 2
  let candidate = `${safe}_${n}`
  while (used.has(candidate)) {
    n += 1
    candidate = `${safe}_${n}`
  }
  used.add(candidate)
  return candidate
}

/** 按顺序为引脚集合分配最终唯一字段名（两后端共用）。 */
export function pinFieldIdents(
  config: ProjectConfig,
  pins: ReadonlyArray<Pick<PinAssignment, 'pin' | 'label'>>,
  reserved: Iterable<string> = [],
): string[] {
  const used = new Set(reserved)
  return pins.map((a) => uniqueIdent(pinFieldIdent(config, a), used))
}
