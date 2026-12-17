import { createController } from './core.js'
import { createDOMView } from './dom.js'

export { createController, createDOMView }

export function createGuideKit(options) {
  let storage = options.storage
  if (storage === undefined) {
    try {
      storage = (options.root?.ownerDocument ?? document).defaultView.localStorage
    } catch {
      storage = null
    }
  }
  return createController({ ...options, storage }, createDOMView(options))
}
