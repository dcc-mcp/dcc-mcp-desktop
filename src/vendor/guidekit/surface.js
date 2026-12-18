// Trusted host code. A course can name controls, never supply a handler or destination.
export class SurfaceAdapter {
  #controls
  constructor(id, controls) {
    if (typeof id !== 'string' || !id.trim()) throw Error('invalid_surface')
    for (const [name, control] of Object.entries(controls)) {
      if (!name || typeof control?.label !== 'string' || !control.label.trim())
        throw Error('invalid_control')
      const valid =
        (control.kind === 'fact' &&
          typeof control.activate === 'function' &&
          typeof control.read === 'function') ||
        (['handoff', 'return'].includes(control.kind) &&
          typeof control.target === 'string' &&
          control.target.trim()) ||
        (control.kind === 'verify' && typeof control.verify === 'function')
      if (!valid) throw Error('unknown_capability')
    }
    this.id = id
    this.#controls = new Map(Object.entries(controls))
  }
  #control(step) {
    const control = this.#controls.get(step.anchor)
    if (!control || step.surface !== this.id || control.kind !== step.kind) throw Error('missing_target')
    return control
  }
  resolveAnchor(step) {
    try {
      return this.#control(step).label
    } catch {
      return null
    }
  }
  openExternal(step) {
    return this.#route(step, 'handoff')
  }
  returnTo(step) {
    return this.#route(step, 'return')
  }
  #route(step, kind) {
    const control = this.#control(step)
    if (step.kind !== kind || control.target !== step.target) throw Error('wrong_target')
    return control.target
  }
  activate(step) {
    if (step.kind !== 'fact') throw Error('not_interactive')
    this.#control(step).activate()
  }
  observe(step) {
    if (step.kind !== 'fact') throw Error('not_observable')
    const control = this.#control(step)
    return control.read() === true
  }
  async verify(step, receipt, signal) {
    if (step.kind !== 'verify') throw Error('not_verifiable')
    return this.#control(step).verify(receipt, signal)
  }
}

export function register(...surfaces) {
  const byId = new Map(surfaces.map((surface) => [surface.id, surface]))
  if (byId.size !== surfaces.length) throw Error('duplicate_surface')
  return (id) => {
    const adapter = byId.get(id)
    if (!adapter) throw Error('unknown_surface')
    return adapter
  }
}
