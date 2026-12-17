export type Kind =
  | 'tooltip'
  | 'popover'
  | 'hotspot'
  | 'spotlight'
  | 'modal'
  | 'banner'
  | 'toast'
  | 'inline'
  | 'checklist'
  | 'sidebar'
  | 'survey'
export type Facts = Record<string, boolean>
export interface Action {
  id: string
  label: string
}
export interface Step {
  kind: Kind
  title?: string
  badge?: string
  body?: string
  anchor?: string
  advanceOn?: string
  actions?: readonly Action[]
  items?: readonly (Action & { done?: boolean })[]
  options?: readonly string[]
  nextLabel?: string
}
export interface Guide {
  id: string
  trigger: 'first' | 'upgrade' | 'version' | 'revision' | 'condition' | 'event' | 'manual'
  steps: readonly Step[]
  priority?: number
  revision?: string
  event?: string
  when?: Facts
}
export interface Active {
  id: string
  index: number
  total: number
  step: Step
}
export interface ActionDetail {
  guideId: string
  index: number
  value?: string
}
export interface Options {
  product: string
  user: string
  version: string
  previousVersion?: string
  autoBudget?: number
  guides: readonly Guide[]
  storage?: Pick<Storage, 'getItem' | 'setItem'> | null
  now?: () => number
  root?: HTMLElement
  resolveAnchor?: (id: string) => HTMLElement | null | undefined
  onAction?: (id: string, detail: ActionDetail) => void
  onChange?: (snapshot: Active | null) => void
  toastMs?: number
  hostControls?: boolean
  mountContent?: (container: HTMLElement, active: Active, api: GuideKit) => void | (() => void)
  labels?: Partial<Record<'guide' | 'close' | 'later' | 'next' | 'done' | 'expand', string>>
}
export interface GuideKit {
  current(): Active | null
  start(facts?: Facts): boolean
  update(facts?: Facts): boolean
  emit(event: string, facts?: Facts): boolean
  replay(id: string): boolean
  next(): boolean
  refresh(): boolean
  dismiss(): boolean
  snooze(ms?: number): boolean
  complete(): boolean
  destroy(): void
}
export interface View {
  available(step: Step): boolean
  show(active: Active, api: GuideKit, action: (id: string, value?: string) => void): void
  clear(): void
  refresh(active: Active): boolean
}
export function createGuideKit(options: Options): GuideKit
export function createController(options: Options, view: View): GuideKit
export function createDOMView(options: Options): View
