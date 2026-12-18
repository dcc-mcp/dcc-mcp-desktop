let serial = 0
const anchored = new Set(['tooltip', 'popover', 'spotlight', 'hotspot'])
const clamp = (n, min, max) => Math.max(min, Math.min(n, max))

// Prefer the first fully visible side, otherwise maximize visible area.
export function position(rect, w, h, width, height) {
  const pad = 12
  const cx = (rect.left + rect.right) / 2
  const left = clamp(cx - w / 2, pad, width - w - pad)
  const above = rect.top - 2 * pad,
    below = height - rect.bottom - 2 * pad
  const flip = below < h && above > below
  const maxHeight = flip ? above : below
  const top = flip ? rect.top - pad - Math.min(h, maxHeight) : rect.bottom + pad
  return { left, top, maxHeight, flip, arrow: clamp(cx - left, 18, w - 18) }
}

export function createDOMView(options) {
  const root = options.root ?? document.body
  const doc = root.ownerDocument,
    win = doc.defaultView
  const target = (s) => options.resolveAnchor?.(s.anchor)
  const element = (tag, cls) => {
    const el = doc.createElement(tag)
    if (cls) el.className = 'gk-' + cls
    return el
  }
  function available(s) {
    if (!anchored.has(s.kind) && s.kind !== 'inline') return root.isConnected
    const el = target(s)
    if (!el?.isConnected || el.ownerDocument !== doc || el.closest('[hidden],[inert]')) return false
    if (s.kind !== 'inline' && typeof el.checkVisibility === 'function') {
      if (!el.checkVisibility({ visibilityProperty: true, checkVisibilityCSS: true })) return false
    } else {
      const style = win.getComputedStyle(el)
      if (style.display === 'none' || style.visibility === 'hidden') return false
    }
    if (s.kind === 'inline') return true
    const r = el.getBoundingClientRect()
    const center = (r.left + r.right) / 2
    return (
      r.width > 0 &&
      r.height > 0 &&
      r.top >= 0 &&
      r.bottom <= win.innerHeight &&
      center >= 12 &&
      center <= win.innerWidth - 12 &&
      Math.max(r.top, win.innerHeight - r.bottom) >= 120
    )
  }
  let cleanup, refresh, localize
  function show(snapshot, api, action) {
    const { step: s, index, total } = snapshot
    const updates = []
    const bind = (fn) => {
      updates.push(fn)
      fn()
    }
    const node = (tag, cls, label) => {
      const el = element(tag, cls)
      if (label)
        bind(() => {
          const value = typeof label === 'function' ? label() : api.t(label)
          if (el.textContent !== value) el.textContent = value
        })
      return el
    }
    const progress = { current: index + 1, total }
    const modal = s.kind === 'modal' || s.kind === 'survey' || s.kind === 'sidebar'
    const floating = anchored.has(s.kind)
    const previous = doc.activeElement
    const layer = node('div', 'layer')
    layer.dataset.kind = s.kind
    const panel = node(modal ? 'dialog' : 'section', 'panel')
    if (options.hostControls) layer.dataset.hostControls = 'true'
    const id = 'gk-' + ++serial
    panel.id = id
    panel.tabIndex = -1
    panel.setAttribute('role', modal || floating ? 'dialog' : 'region')
    bind(() => {
      layer.lang = api.locale
      if (layer.dir !== api.dir) layer.dir = api.dir
      panel.setAttribute('aria-label', api.t(s.title) || api.label('guide'))
    })
    const controller = new win.AbortController()
    const listen = (el, event, fn, capture = false) =>
      el.addEventListener(event, fn, { capture, signal: controller.signal })
    const button = (label, fn, cls = 'button') => {
      const el = node('button', cls, label)
      el.type = 'button'
      listen(el, 'click', fn)
      return el
    }
    const caption = node('div', 'caption')
    if (total > 1 && !options.hostControls) {
      const count = node('span', 'count', () => api.label('progress', progress))
      count.setAttribute('role', 'img')
      bind(() => count.setAttribute('aria-label', api.label('step', progress)))
      caption.append(count)
    }
    if (s.badge && !options.hostControls) caption.append(node('span', 'badge', s.badge))
    if (s.title && !options.hostControls) caption.append(node('strong', 'title', s.title))
    const close = button('×', api.dismiss, 'close')
    bind(() => close.setAttribute('aria-label', api.label('close')))
    if (!options.hostControls) caption.append(close)
    if (caption.childElementCount) panel.append(caption)
    const message = node('div', 'message', s.body)
    message.id = id + '-body'
    message.setAttribute('aria-live', 'polite')
    if (s.kind === 'toast') message.setAttribute('role', 'status')
    panel.append(message)
    if (s.body) panel.setAttribute('aria-describedby', message.id)
    if (s.items?.length) {
      const list = node('ul', 'list')
      for (const item of s.items) {
        const row = node('li')
        const control = button(
          () => (item.done ? '✓ ' : '○ ') + api.t(item.label),
          () => action(item.id),
          'item',
        )
        bind(() =>
          control.setAttribute(
            'aria-label',
            api.label(item.done ? 'checked' : 'unchecked', { label: api.t(item.label) }),
          ),
        )
        control.disabled = !!item.done
        row.append(control)
        list.append(row)
      }
      panel.append(list)
    }
    const controls = node('div', 'controls')
    if (s.kind === 'survey') {
      for (const value of s.options) {
        controls.append(
          button(value, () => action('answer', typeof value === 'string' ? value : value.key)),
        )
      }
    }
    for (const a of s.actions ?? []) controls.append(button(a.label, () => action(a.id)))
    if (index > 0) controls.append(button(() => api.label('back'), api.back, 'back'))
    if (!['toast', 'inline'].includes(s.kind))
      controls.append(
        button(
          () => api.label('later'),
          () => api.snooze(),
        ),
      )
    if (!s.advanceOn)
      controls.append(
        button(
          () => api.t(s.nextLabel) || api.label(index + 1 < total ? 'next' : 'done'),
          api.next,
          'primary',
        ),
      )
    const content = node('div', 'content')
    if (options.mountContent) panel.append(content)
    if (!options.hostControls) panel.append(controls)
    const ring = node('div', 'ring')
    ring.setAttribute('aria-hidden', 'true')
    const dot = button(
      '?',
      () => {
        panel.hidden = !panel.hidden
        dot.setAttribute('aria-expanded', String(!panel.hidden))
        if (!panel.hidden) {
          layout()
          panel.focus({ preventScroll: true })
        }
      },
      'dot',
    )
    bind(() => dot.setAttribute('aria-label', api.t(s.title) || api.label('expand')))
    dot.setAttribute('aria-controls', id)
    dot.setAttribute('aria-expanded', 'false')
    if (s.kind === 'hotspot') {
      panel.hidden = true
      layer.append(dot)
    }
    if (s.kind === 'spotlight') layer.append(ring)
    const arrow = node('span', 'arrow')
    arrow.setAttribute('aria-hidden', 'true')
    layer.append(panel)
    if (s.kind === 'popover' || s.kind === 'tooltip') layer.append(arrow)
    const mount = s.kind === 'inline' ? target(s) : root
    mount.append(layer)
    let anchor, observer, frame, timer, disposeContent, intersection, mutations
    function unbind() {
      if (!anchor) return
      const ids = (anchor.getAttribute('aria-describedby') ?? '')
        .split(/\s+/)
        .filter((v) => v && v !== message.id)
      if (ids.length) anchor.setAttribute('aria-describedby', ids.join(' '))
      else anchor.removeAttribute('aria-describedby')
      observer?.unobserve(anchor)
      intersection?.unobserve(anchor)
      anchor = null
    }
    let previousGeometry
    function layout() {
      if (!floating) return true
      if (!available(s)) {
        if (anchor && (!anchor.isConnected || target(s) !== anchor)) unbind()
        layer.hidden = true
        return false
      }
      layer.hidden = false
      const el = target(s)
      if (el !== anchor) {
        unbind()
        anchor = el
        observer?.observe(el)
        intersection?.observe(el)
        if (s.body && s.kind !== 'hotspot') {
          el.setAttribute(
            'aria-describedby',
            [el.getAttribute('aria-describedby'), message.id].filter(Boolean).join(' '),
          )
        }
      }
      const r = el.getBoundingClientRect()
      const w = win.innerWidth,
        h = win.innerHeight
      const width = panel.offsetWidth,
        height = panel.scrollHeight + 2
      const geometry = [r.left, r.right, r.top, r.bottom, r.width, r.height, width, height, w, h]
      if (previousGeometry && geometry.every((v, i) => v === previousGeometry[i])) return true
      previousGeometry = geometry
      const pos = position(r, width, height, w, h)
      const { left, top, flip, maxHeight } = pos
      Object.assign(panel.style, { left: left + 'px', top: top + 'px', maxHeight: maxHeight + 'px' })
      arrow.dataset.edge = flip ? 'bottom' : 'top'
      Object.assign(arrow.style, {
        left: left + pos.arrow - 6 + 'px',
        top: (flip ? r.top - 12 : top) - 6 + 'px',
      })
      Object.assign(ring.style, {
        left: r.left - 4 + 'px',
        top: r.top - 4 + 'px',
        width: r.width + 8 + 'px',
        height: r.height + 8 + 'px',
      })
      Object.assign(dot.style, {
        left: clamp(r.right - 10, 4, w - 36) + 'px',
        top: clamp(r.top - 18, 4, h - 36) + 'px',
      })
      return true
    }
    function schedule() {
      if (!controller.signal.aborted && !frame)
        frame = win.requestAnimationFrame(() => {
          frame = 0
          api.refresh()
        })
    }
    refresh = () => {
      if (s.kind === 'inline' && target(s) !== layer.parentNode) {
        if (!available(s)) {
          layer.remove()
          return false
        }
        target(s).append(layer)
      }
      return layout()
    }
    if (floating) {
      mutations = new win.MutationObserver(() => {
        if (!anchor?.isConnected || target(s) !== anchor) schedule()
      })
      mutations.observe(doc.body, { childList: true, subtree: true })
      listen(win, 'resize', schedule)
      if (win.visualViewport) listen(win.visualViewport, 'resize', schedule)
      if (win.IntersectionObserver) intersection = new win.IntersectionObserver(schedule)
      listen(
        doc,
        'pointerdown',
        (e) => {
          if (
            !layer.contains(e.target) &&
            !anchor?.contains(e.target) &&
            ['tooltip', 'popover'].includes(s.kind)
          )
            api.dismiss()
        },
        true,
      )
      listen(doc, 'scroll', schedule, true)
      if (win.ResizeObserver) {
        observer = new win.ResizeObserver(schedule)
        observer.observe(panel)
      }
    }
    cleanup = () => {
      controller.abort()
      win.clearTimeout(timer)
      if (frame) win.cancelAnimationFrame(frame)
      unbind()
      mutations?.disconnect()
      observer?.disconnect()
      intersection?.disconnect()
      const restore = layer.contains(doc.activeElement)
      if (modal && panel.open) panel.close()
      try {
        disposeContent?.()
      } finally {
        layer.remove()
        if (restore && previous?.isConnected) previous.focus({ preventScroll: true })
      }
    }
    listen(doc, 'keydown', (e) => {
      if (e.key !== 'Escape' || e.defaultPrevented || e.isComposing) return
      if (modal || floating || layer.contains(e.target) || anchor?.contains(e.target)) {
        e.preventDefault()
        api.dismiss()
      }
    })
    localize = () => {
      for (const update of updates) update()
      layout()
    }
    if (options.mountContent) {
      disposeContent = options.mountContent(content, snapshot, api)
      if (controller.signal.aborted) {
        disposeContent?.()
        return
      }
    }
    layout()
    if (modal) {
      panel.setAttribute('aria-modal', 'true')
      listen(panel, 'cancel', (e) => {
        e.preventDefault()
        api.dismiss()
      })
      panel.showModal()
      panel.focus({ preventScroll: true })
    } else if (floating && !panel.hidden && s.kind !== 'tooltip') {
      panel.focus({ preventScroll: true })
    }
    if (s.kind === 'toast' && !options.hostControls && !s.actions?.length && !s.advanceOn) {
      timer = win.setTimeout(() => {
        if (!layer.contains(doc.activeElement)) api.next()
      }, options.toastMs ?? 8000)
      listen(layer, 'pointerenter', () => win.clearTimeout(timer))
    }
  }
  return {
    available,
    show,
    localize: () => localize?.(),
    refresh: () => refresh?.() ?? false,
    clear() {
      const dispose = cleanup
      cleanup = refresh = localize = null
      dispose?.()
    },
  }
}
