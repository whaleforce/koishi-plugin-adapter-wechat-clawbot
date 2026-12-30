import { enUS, zhCN } from './locales'

type Dict = Record<string, any>

const DICTS: Record<string, Dict> = {
  'zh-CN': zhCN,
  'en-US': enUS,
}

export type SupportedLocale = 'zh-CN' | 'en-US'

/** 把浏览器 / 配置里的各种 locale 写法归一成插件支持的语言。 */
export function normalizeLocale(locale?: string | null): SupportedLocale | undefined {
  const value = String(locale || '').trim().toLowerCase().replace(/_/g, '-')
  if (!value) return undefined
  if (value === 'zh' || value.startsWith('zh-')) return 'zh-CN'
  if (value === 'en' || value.startsWith('en-')) return 'en-US'
  return undefined
}

/** 解析 HTTP Accept-Language，按 q 权重取第一个支持的语言。 */
export function localeFromAcceptLanguage(header?: string | null): SupportedLocale | undefined {
  if (!header) return undefined
  const entries: Array<{ tag: string; q: number; index: number }> = []
  String(header).split(',').forEach((part, index) => {
    const [tag, ...params] = part.trim().split(';')
    if (!tag) return
    let q = 1
    for (const param of params) {
      const match = /^\s*q\s*=\s*([0-9.]+)\s*$/i.exec(param)
      if (match) q = Number(match[1])
    }
    if (!Number.isFinite(q) || q <= 0) return
    entries.push({ tag, q, index })
  })
  entries.sort((a, b) => b.q - a.q || a.index - b.index)
  for (const entry of entries) {
    const locale = normalizeLocale(entry.tag)
    if (locale) return locale
  }
  return undefined
}

/** 直接从内置字典取文案，避免依赖会话/孤立 i18n 服务实例。 */
export function translate(locale: string | undefined, path: string, params?: any[]) {
  const dict = DICTS[normalizeLocale(locale) || 'zh-CN'] || DICTS['zh-CN']
  let value: any = path.split('.').reduce((current: any, key) => current?.[key], dict)
  if (typeof value !== 'string') value = path
  if (params?.length) {
    value = value.replace(/{(\d+)}/g, (match: string, index: string) => {
      const item = params[Number(index)]
      return item === undefined ? match : String(item)
    })
  }
  return value
}

interface LocaleRegistration {
  references: number
  dispose: () => void
}

const registrations = new WeakMap<object, LocaleRegistration>()

/**
 * 在 Bot 构造路径注册 Koishi 字典，兼容 Loader 直接使用默认 Bot 的加载方式。
 * 多实例共享同一份字典，最后一个实例销毁时再注销。
 */
export function registerLocales(ctx: any) {
  const i18n = ctx.root?.i18n || ctx.i18n
  if (!i18n) return
  // Cordis 的上下文属性会返回不同访问代理，但其 service ctx 与底层字典稳定。
  const key = i18n.ctx || i18n
  let registration = registrations.get(key)
  if (!registration) {
    const disposeZh = i18n.define('zh-CN', zhCN)
    const disposeEn = i18n.define('en-US', enUS)
    registration = {
      references: 0,
      dispose: () => { disposeZh(); disposeEn() },
    }
    registrations.set(key, registration)
  }
  registration.references++
  let active = true
  ctx.on('dispose', () => {
    if (!active) return
    active = false
    registration!.references--
    if (registration!.references) return
    registration!.dispose()
    registrations.delete(key)
  })
}
