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
  const node = (tag, cls, label) => {
    const el = doc.createElement(tag)
    if (cls) el.className = 'gk-' + cls
    if (label) el.textContent = label
    return el
  }
  function available(s) {
    if (!anchored.has(s.kind) && s.kind !== 'inline') return root.isConnected
    const el = target(s)
    if (!el?.isConnected || el.ownerDocument !== doc || el.closest('[hidden],[inert]')) return false
    const style = win.getComputedStyle(el)
    if (style.display === 'none' || style.visibility === 'hidden') return false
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
  let cleanup, refresh
  function show(snapshot, api, action) {
    const { step: s, index, total } = snapshot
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
    panel.setAttribute('aria-label', s.title || options.labels?.guide || '引导')
    const labels = {
      close: '关闭',
      later: '稍后',
      next: '下一步',
      done: '完成',
      expand: '查看提示',
      ...options.labels,
    }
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
    if (total > 1 && !options.hostControls)
      caption.append(node('span', 'count', index + 1 + ' / ' + total))
    if (s.badge && !options.hostControls) caption.append(node('span', 'badge', s.badge))
    if (s.title && !options.hostControls) caption.append(node('strong', 'title', s.title))
    const close = button('×', api.dismiss, 'close')
    close.setAttribute('aria-label', labels.close)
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
        const control = button((item.done ? '✓ ' : '○ ') + item.label, () => action(item.id), 'item')
        control.disabled = !!item.done
        row.append(control)
        list.append(row)
      }
      panel.append(list)
    }
    const controls = node('div', 'controls')
    if (s.kind === 'survey') {
      for (const value of s.options) {
        controls.append(button(value, () => action('answer', value)))
      }
    }
    for (const a of s.actions ?? []) controls.append(button(a.label, () => action(a.id)))
    if (!['toast', 'inline'].includes(s.kind)) controls.append(button(labels.later, () => api.snooze()))
    if (!s.advanceOn)
      controls.append(
        button(s.nextLabel ?? (index + 1 < total ? labels.next : labels.done), api.next, 'primary'),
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
    dot.setAttribute('aria-label', s.title || labels.expand)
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
      const pos = position(r, panel.offsetWidth, panel.scrollHeight + 2, w, h)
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
    refresh: () => refresh?.() ?? false,
    clear() {
      const dispose = cleanup
      cleanup = refresh = null
      dispose?.()
    },
  }
}
