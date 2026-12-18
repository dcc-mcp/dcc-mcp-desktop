type Message = string | {key: string; defaultText: string}

export interface Binding {
  readonly v: 1
  readonly session_id: string
  readonly guide_id: string
  readonly step_id: string
  readonly surface: string
  readonly checkpoint: number
  readonly seq: number
  readonly correlation_id: number
  readonly expires_at: number | null
}
export interface Step {
  readonly id: string
  readonly surface: string
  readonly anchor: string
  readonly kind: 'fact' | 'handoff' | 'return' | 'private' | 'verify'
  readonly target?: string
  readonly instruction:
    | string
    | (Extract<Message, { key: string }> & { defaultText: string; params?: never })
}
export interface Course {
  readonly id: string
  readonly version: 1
  readonly steps: readonly Step[]
}
export interface Snapshot {
  readonly status:
    | 'active'
    | 'waiting'
    | 'returning'
    | 'verifying'
    | 'failed'
    | 'paused'
    | 'expired'
    | 'completed'
    | 'cancelled'
  readonly binding: Binding
  readonly step: Step
  readonly facts: readonly string[]
  readonly total: number
}
export interface Intent {
  binding: Binding
  action: 'use' | 'enter' | 'ack' | 'retry' | 'pause' | 'resume' | 'cancel' | 'replay'
}
export interface Receipt {
  binding: Binding
  ok: boolean
}
export type Control = { label: string } & (
  | { kind: 'fact'; activate(): void; read(): boolean }
  | { kind: 'handoff' | 'return'; target: string }
  | { kind: 'verify'; verify(binding: Binding, signal?: AbortSignal): Receipt | Promise<Receipt> }
)
export interface PresentationPort<Anchor, State> {
  resolveAnchor(id: string): Anchor | undefined
  present(state: State): void
  focus(id: string): void
  destroy(): void
}
export interface ObservationPort {
  readonly id: string
  resolveAnchor(step: Step): string | null
  activate(step: Step): void
  observe(step: Step): boolean
  openExternal(step: Step): string
  returnTo(step: Step): string
  verify(step: Step, request: Binding, signal?: AbortSignal): Promise<Receipt>
}
export class SurfaceAdapter implements ObservationPort {
  constructor(id: string, controls: Readonly<Record<string, Control>>)
  readonly id: string
  resolveAnchor(step: Step): string | null
  activate(step: Step): void
  observe(step: Step): boolean
  openExternal(step: Step): string
  returnTo(step: Step): string
  verify(step: Step, request: Binding, signal?: AbortSignal): Promise<Receipt>
}
export type Registry = (id: string) => ObservationPort
export function register(...surfaces: ObservationPort[]): Registry
export type RuntimeCommand =
  | { op: 'start'; now: number; session_id: string; guide: Course }
  | { op: 'state'; now: number }
  | {
      op: 'event'
      now: number
      event: { binding: Binding; input: Readonly<Record<string, string | boolean>> }
    }
  | { op: 'restore'; now: number; journal: unknown }
export interface Runtime {
  send(command: RuntimeCommand): Promise<Snapshot>
  close?(): void
}
export interface WasmRuntime extends Runtime {
  handle(
    command: RuntimeCommand | { op: 'save' },
  ): { ok: true; state?: Snapshot; journal?: unknown } | { ok: false; error: string }
  send(command: RuntimeCommand): Promise<Snapshot>
  send(command: { op: 'save' }): Promise<unknown>
  close(): void
}
export function wasmRuntime(bytes: Uint8Array): Promise<WasmRuntime>
export interface SessionOptions {
  now?: () => number
  timeoutMs?: number
  sessionId?: string
  onReplay?: () => void
}
export type Dispatch = (intent?: Intent, accept?: (binding: Binding) => boolean) => Promise<Snapshot>
export function createSession(
  runtime: Runtime,
  guide: Course,
  resolve: Registry,
  options?: SessionOptions,
): Promise<Dispatch>
export function createRuntime(bytes?: Uint8Array): Promise<WasmRuntime>
