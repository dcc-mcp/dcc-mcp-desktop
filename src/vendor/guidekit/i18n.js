// Small synchronous text resolver. Host translators own pluralization and rich formatting.
const en = {
  guide: 'Guide',
  close: 'Close',
  later: 'Later',
  next: 'Next',
  back: 'Back',
  done: 'Done',
  expand: 'Show tip',
  progress: '{current} / {total}',
  step: 'Step {current} of {total}',
  checked: 'Completed: {label}',
  unchecked: 'Pending: {label}',
}
const hans = {
  guide: '引导',
  close: '关闭',
  later: '稍后',
  next: '下一步',
  back: '上一步',
  done: '完成',
  expand: '查看提示',
  progress: '{current} / {total}',
  step: '第 {current} 步，共 {total} 步',
  checked: '已完成，{label}',
  unchecked: '未完成，{label}',
}
const hant = {
  guide: '引導',
  close: '關閉',
  later: '稍後',
  next: '下一步',
  back: '上一步',
  done: '完成',
  expand: '查看提示',
  progress: '{current} / {total}',
  step: '第 {current} 步，共 {total} 步',
  checked: '已完成，{label}',
  unchecked: '未完成，{label}',
}
const builtins = new Map([
  ['en', en],
  ['zh-Hans', hans],
  ['zh-Hant', hant],
])
const nonblank = (value) => typeof value === 'string' && value.trim().length > 0
export const isMessage = (m) =>
  nonblank(m) ||
  (typeof m === 'object' &&
    !Array.isArray(m) &&
    nonblank(m?.key) &&
    (m.defaultText === undefined || typeof m.defaultText === 'string') &&
    (m.params === undefined ||
      (!!m.params &&
        typeof m.params === 'object' &&
        !Array.isArray(m.params) &&
        Object.values(m.params).every((v) => ['number', 'string', 'boolean'].includes(typeof v)))))

// Cache locale metadata only. Never retain user messages or translation results here.
const locales = new Map()
const plans = new Map()
const indexes = new WeakMap()
function remember(cache, key, data) {
  if (cache.size >= 64) cache.delete(cache.keys().next().value)
  cache.set(key, data)
  return data
}
function parse(tag) {
  if (!nonblank(tag)) return null
  if (locales.has(tag)) return locales.get(tag)
  try {
    return remember(locales, tag, new Intl.Locale(tag))
  } catch {
    return null
  }
}
function tags(locale) {
  const { language, baseName, script, region } = locale
  const result = [locale.toString(), baseName]
  if (language === 'zh') {
    const variant = locale.maximize().script
    if (region) {
      result.push('zh-' + variant + '-' + region)
      const regional = new Intl.Locale('zh-' + region)
      if (regional.maximize().script === variant) result.push(regional.baseName)
    }
    result.push('zh-' + variant)
    // Never silently use a mainland catalog for a Traditional Chinese locale.
    if (variant === 'Hans') result.push('zh')
  } else {
    if (script) result.push(language + '-' + script)
    result.push(language)
  }
  return result
}
function direction(locale) {
  const info = locale.getTextInfo?.() ?? locale.textInfo
  return (
    info?.direction ??
    (['Arab', 'Hebr', 'Thaa', 'Nkoo', 'Adlm', 'Syrc', 'Rohg'].includes(locale.maximize().script)
      ? 'rtl'
      : 'ltr')
  )
}
function plan(tag, fallbackTag) {
  const fallback = parse(fallbackTag) ?? parse('en')
  const locale = parse(tag) ?? fallback
  const key = locale.toString() + '|' + fallback.toString()
  if (plans.has(key)) return plans.get(key)
  const candidates = tags(locale)
  if (
    locale.language !== 'zh' ||
    fallback.language !== 'zh' ||
    locale.maximize().script === fallback.maximize().script
  )
    candidates.push(...tags(fallback))
  return remember(plans, key, {
    name: locale.toString(),
    chain: [...new Set(candidates)],
    dir: direction(locale),
  })
}
function indexFor(messages, force) {
  if (!messages || typeof messages !== 'object') return null
  if (!force && indexes.has(messages)) return indexes.get(messages)
  const index = new Map()
  for (const name of Object.keys(messages)) {
    const locale = parse(name)
    if (locale) index.set(locale.toString(), name)
  }
  indexes.set(messages, index)
  return index
}
function interpolate(value, params) {
  if (!value.includes('{')) return value
  return value.replace(/\{([\w.-]+)\}/g, (token, key) =>
    Object.hasOwn(params, key) ? String(params[key]) : token,
  )
}
export function createTranslator(options) {
  let settings = options
  let requested = options.locale ?? 'zh-Hans'
  let current = plan(requested, settings.fallbackLocale)
  let catalogs = indexFor(settings.messages, false)
  function set(tag, overrides) {
    if (overrides === undefined && (tag === requested || tag === current.name)) return false
    if (overrides !== undefined) {
      settings = { ...settings, ...overrides }
      catalogs = indexFor(settings.messages, true)
    }
    const next = plan(tag, settings.fallbackLocale)
    requested = tag
    if (next.name === current.name && overrides === undefined) return false
    current = next
    return true
  }
  function lookup(key, params, system) {
    for (const tag of current.chain) {
      let value
      try {
        value = settings.translate?.(key, params, tag)
      } catch {
        /* missing message */
      }
      if (nonblank(value) && value !== key) return interpolate(value, params)
      const name = catalogs?.get(tag)
      const catalog = name && settings.messages[name]
      if (catalog && Object.hasOwn(catalog, key) && nonblank(catalog[key]))
        return interpolate(catalog[key], params)
      if (system && builtins.has(tag) && Object.hasOwn(en, system))
        return interpolate(builtins.get(tag)[system], params)
    }
    return ''
  }
  function t(message) {
    if (typeof message === 'string') return message
    if (!isMessage(message)) return ''
    const { key, params = {}, defaultText = '' } = message
    return lookup(key, params) || interpolate(defaultText, params)
  }
  function system(name, params = {}) {
    if (!Object.hasOwn(en, name)) return ''
    const override = options.labels?.[name]
    if (override) {
      const label =
        typeof override === 'string'
          ? interpolate(override, params)
          : t({ ...override, params: { ...override.params, ...params } })
      if (nonblank(label)) return label
    }
    return lookup('guidekit.' + name, params, name) || interpolate(en[name], params)
  }
  return {
    t,
    set,
    system,
    get locale() {
      return current.name
    },
    get dir() {
      return ['rtl', 'ltr'].includes(settings.dir) ? settings.dir : current.dir
    },
  }
}
