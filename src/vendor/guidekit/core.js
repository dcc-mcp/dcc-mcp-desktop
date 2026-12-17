import { createTranslator, isMessage } from './i18n.js'
// Delivery only. Domain completion is owned by the host.
const kinds = new Set([
  'tooltip',
  'popover',
  'spotlight',
  'hotspot',
  'inline',
  'banner',
  'modal',
  'sidebar',
  'checklist',
  'survey',
  'toast',
])
const triggers = new Set(['first', 'version', 'upgrade', 'revision', 'event', 'condition', 'manual'])
const text = (value) => typeof value === 'string' && !!value.trim()
const records = (rows) =>
  Array.isArray(rows) && rows.every((row) => text(row?.id) && isMessage(row.label))

function validStep(s) {
  if (
    !kinds.has(s?.kind) ||
    (![s.title, s.body, s.badge].some(isMessage) && !s.items?.length && !s.actions?.length)
  )
    return false
  if (['tooltip', 'popover', 'spotlight', 'hotspot', 'inline'].includes(s.kind) && !text(s.anchor))
    return false
  if (
    s.kind === 'survey' &&
    (!Array.isArray(s.options) || !s.options.length || !s.options.every(isMessage))
  )
    return false
  return (
    records(s.actions ?? []) &&
    records(s.items ?? []) &&
    [s.title, s.body, s.badge, s.nextLabel].every((v) => v === undefined || isMessage(v)) &&
    [s.advanceOn, s.anchor].every((v) => v === undefined || text(v))
  )
}

function validGuide(g) {
  if (!text(g?.id) || !triggers.has(g.trigger) || !Array.isArray(g.steps) || !g.steps.length)
    return false
  if ((g.trigger === 'event' && !text(g.event)) || (g.trigger === 'revision' && !text(g.revision)))
    return false
  if (g.when !== undefined && (!g.when || typeof g.when !== 'object' || Array.isArray(g.when)))
    return false
  if (g.revision !== undefined && !text(g.revision)) return false
  if (g.trigger === 'condition' && !Object.keys(g.when ?? {}).length) return false
  return (
    Number.isFinite(g.priority ?? 0) &&
    Object.values(g.when ?? {}).every((v) => typeof v === 'boolean') &&
    g.steps.every(validStep)
  )
}

function upgraded(from, to) {
  const release = /^\d{1,9}\.\d{1,9}(?:\.\d{1,9})?$/
  if (!text(from) || !release.test(from) || !release.test(to)) return false
  const a = from.split('.').map(Number),
    b = to.split('.').map(Number)
  for (let i = 0; i < 3; i++) {
    const diff = (b[i] ?? 0) - (a[i] ?? 0)
    if (diff) return diff > 0
  }
  return false
}

function deliveryLog({ product, user, version, storage }) {
  const memory = new Map(),
    failed = new Map()
  const key = (g) =>
    'guidekit:1:' +
    JSON.stringify([
      product,
      user,
      g.id,
      g.trigger,
      ['version', 'upgrade'].includes(g.trigger) ? version : '',
      g.trigger === 'first' ? '' : (g.revision ?? ''),
    ])
  return {
    read(g) {
      const id = key(g)
      if (storage) {
        try {
          const raw = storage.getItem(id)
          if (failed.has(id) && failed.get(id) === raw) return memory.get(id)
          failed.delete(id)
          return JSON.parse(raw ?? 'null')
        } catch {
          /* fall through to session state */
        }
      }
      return memory.get(id)
    },
    write(g, state, until) {
      const id = key(g),
        entry = { state, until }
      memory.set(id, entry)
      try {
        storage?.setItem(id, JSON.stringify(entry))
        failed.delete(id)
      } catch {
        try {
          failed.set(id, storage.getItem(id))
        } catch {
          /* session only */
        }
      }
    },
  }
}

export function createController(config, view) {
  const i18n = createTranslator(config)
  const { product, user, version, previousVersion, now = Date.now, autoBudget = 1 } = config
  if (![product, user, version].every(text)) throw new TypeError('Provide product, user and version')
  if (!Number.isSafeInteger(autoBudget) || autoBudget < 0) throw new TypeError('Invalid autoBudget')
  const guides = config.guides.filter(validGuide).sort((a, b) => (b.priority ?? 0) - (a.priority ?? 0))
  if (new Set(guides.map((g) => g.id)).size !== guides.length) throw new TypeError('Duplicate guide id')
  const log = deliveryLog(config),
    facts = Object.create(null)
  const allowed = (g) => Object.entries(g.when ?? {}).every(([k, v]) => facts[k] === v)
  const queued = new Set()
  let active = null,
    pending = null,
    disposed = false,
    started = false,
    remaining = autoBudget
  const current = () =>
    active && {
      id: active.g.id,
      index: active.i,
      total: active.g.steps.length,
      step: active.g.steps[active.i],
    }
  const eligible = (g) => {
    if (!allowed(g) || (g.trigger === 'upgrade' && !upgraded(previousVersion, version))) return false
    const h = log.read(g)
    return !h || (h.state === 'snoozed' && h.until <= now())
  }
  function clear(waiting = null) {
    const hadView = !!active
    active = null
    pending = waiting
    view.clear()
    if (hadView) config.onChange?.(null)
  }
  function present(g, i, automatic = false) {
    if (disposed || !allowed(g) || !view.available(g.steps[i])) return false
    const step = g.steps[i]
    const labels = [...(step.actions ?? []), ...(step.items ?? [])].map((a) => a.label)
    if (![step.title, step.body, step.badge, ...labels].some((m) => text(i18n.t(m)))) return false
    if ([...labels, ...(step.options ?? [])].some((m) => !text(i18n.t(m)))) return false
    if (automatic && g.trigger !== 'event' && log.read(g)?.state !== 'snoozed') remaining--
    queued.delete(g)
    active = pending = null
    view.clear()
    const token = (active = { g, i })
    try {
      view.show(current(), api, (id, value) => {
        if (active === token) config.onAction?.(id, { guideId: g.id, index: i, value })
      })
    } catch (error) {
      if (active === token) clear()
      throw error
    }
    if (active !== token) return true
    queueMicrotask(() => {
      if (active === token && g.trigger !== 'manual' && eligible(g)) log.write(g, 'shown')
    })
    config.onChange?.(current())
    return true
  }
  function pick(eventsOnly = false) {
    if (!started || disposed || active || pending) return false
    for (const g of guides) {
      if (g.trigger === 'manual') continue
      if (
        g.trigger === 'event'
          ? !queued.has(g)
          : eventsOnly || (!remaining && log.read(g)?.state !== 'snoozed')
      )
        continue
      if (!eligible(g)) {
        queued.delete(g)
        continue
      }
      if (present(g, 0, true)) return true
    }
    return false
  }
  function finish(state, until) {
    const token = active ?? pending
    if (!token) return false
    log.write(token.g, state, until)
    clear()
    queueMicrotask(() => pick(true))
    return true
  }
  function advance() {
    const token = active
    const { g, i } = token
    if (i + 1 === g.steps.length) return finish('completed')
    if (present(g, i + 1)) return true
    if (active === token) clear({ g, i: i + 1 })
    return false
  }
  function sync(patch) {
    if (disposed) return false
    Object.assign(facts, patch)
    const token = active ?? pending
    if (token && !allowed(token.g)) clear()
    for (const g of queued) if (!allowed(g)) queued.delete(g)
    return true
  }
  const api = {
    current,
    t: i18n.t,
    get locale() {
      return i18n.locale
    },
    get dir() {
      return i18n.dir
    },
    label: i18n.system,
    setLocale(locale, overrides) {
      if (disposed) return
      if (!i18n.set(locale, overrides)) return
      if (active) view.localize?.(current(), api)
    },
    back() {
      return !!active && active.i > 0 && present(active.g, active.i - 1)
    },
    start(patch = {}) {
      if (disposed || started) return false
      started = true
      sync(patch)
      return pick()
    },
    update(patch = {}) {
      return sync(patch) && pick()
    },
    emit(event, patch = {}) {
      if ((!started && !active) || !text(event) || !sync(patch)) return false
      for (const g of guides) {
        if (
          g.trigger === 'event' &&
          g.event === event &&
          g !== active?.g &&
          g !== pending?.g &&
          eligible(g)
        )
          queued.add(g)
      }
      if (queued.size > 8) for (const g of guides.filter((g) => queued.has(g)).slice(8)) queued.delete(g)
      if (active && current().step.advanceOn === event) return advance()
      return pick()
    },
    replay(id) {
      const g = guides.find((g) => g.id === id)
      return !!g && present(g, 0)
    },
    next: () => !!active && !current().step.advanceOn && advance(),
    complete: () => finish('completed'),
    dismiss: () => finish('dismissed'),
    snooze: (ms = 86400000) => Number.isFinite(ms) && ms > 0 && finish('snoozed', now() + ms),
    refresh() {
      if (disposed) return false
      if (pending) return present(pending.g, pending.i)
      if (!active) return pick()
      const token = active
      if (view.refresh(current())) return true
      if (active === token) clear(token)
      return false
    },
    destroy() {
      if (disposed) return
      disposed = true
      queued.clear()
      clear()
    },
  }
  return api
}
