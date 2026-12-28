import { cuemeshClient, type CueMeshRunRecord } from '../api/cuemeshClient';
import { EngineSelectionError, type EngineRunOptions } from '../api/engineOptions';
import {
  engineOwner, nativeEngineMatch, nextEngineRequest, ownsEngineTarget, planFor, useEngineSelections,
  type EngineOwner, type EngineSelection,
} from './engineSelection';
import type { WorkbenchState } from './useWorkbenchStore';

export function selectedEngine(state: WorkbenchState, connection: number) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  return planFor(engineOwner(thread, state.activeAgentId || state.leadAgentId, connection));
}

export function engineBlocker(state: WorkbenchState, reusingPrompt: boolean) {
  const thread = state.threads.find(item => item.id === state.activeThreadId);
  if (reusingPrompt) return 'runtimePicker.otherActions';
  if (thread?.running || state.queuedPrompts.some(item => !item.threadId || item.threadId === thread?.id) ||
      (thread && state.pendingApprovalsBySession[thread.cuemeshSessionId]?.length)) return 'runtimePicker.busy';
  if (!state.composerText.trim() || state.pendingFiles.length || state.pendingImages.length ||
      state.pendingFeedRefs.length || state.pendingThreadRefs.length || state.pendingDccRefs.length ||
      state.pendingSkillIds.length || state.quotedSelection || state.composerVoiceMeta ||
      state.activeBoundDccId || state.agentAffinities[thread?.agentId || state.activeAgentId]?.mode === 'pinned') {
    return 'runtimePicker.textOnly';
  }
  return null;
}

const activeTurns = new WeakMap<EngineSelection, EngineTurn>();

/** Binds one manual send. Never recreate a selection from a late callback. */
export class EngineTurn {
  private current: EngineSelection;
  private phase: 'new' | 'checking' | 'prepared' | 'admitted' | 'finished' = 'new';
  private posted?: EngineRunOptions;
  private runId?: string;
  private acceptedSeq?: number;
  private invalid = false;

  constructor(selection: EngineSelection, readonly owner: EngineOwner) {
    this.current = selection;
    this.owner = Object.freeze({ ...owner });
  }

  private ownsSelection() {
    return cuemeshClient.getConnectionRevision() === this.owner.connection &&
      planFor(this.current.owner) === this.current;
  }

  private replace(changes: Partial<EngineSelection>) {
    const next = Object.freeze({ ...this.current, ...changes });
    if (this.phase !== 'finished') activeTurns.set(next, this);
    const replaced = useEngineSelections.getState().replace(this.current, next);
    if (replaced) this.current = next;
    return replaced;
  }

  async options(isCurrent: () => boolean): Promise<EngineRunOptions> {
    const { agentId, sessionId } = this.owner;
    if (this.phase !== 'new' || !sessionId || !isCurrent() || !this.ownsSelection() ||
        !ownsEngineTarget(this.current, this.owner) || activeTurns.has(this.current)) {
      throw new EngineSelectionError('stale');
    }
    activeTurns.set(this.current, this);
    this.phase = 'checking';
    const catalog = await cuemeshClient.getEngineOptions(agentId, sessionId);
    const execution = nextEngineRequest(this.current, this.owner, catalog);
    // Claim the selection even when the revision is unchanged. A racing callback
    // holding the pre-refresh object cannot admit another run.
    if (!execution || !isCurrent() || !this.ownsSelection() || this.invalid ||
        !this.replace({ owner: this.owner, revision: execution.revision })) {
      throw new EngineSelectionError('stale');
    }
    this.posted = Object.freeze({ model: this.current.model, execution: Object.freeze(execution) });
    this.phase = 'prepared';
    return this.posted;
  }

  private matchesRun(run: CueMeshRunRecord) {
    const sent = this.posted;
    const receipt = run.execution;
    return !!sent && !!receipt && typeof run.id === 'string' && !!run.id.trim() && (!this.runId || run.id === this.runId) &&
      run.session_id === sent.execution.session_id && run.agent_id === sent.execution.agent_id &&
      receipt.engine_id === sent.execution.engine_id && receipt.revision === sent.execution.revision &&
      receipt.context === sent.execution.context && receipt.model === sent.model;
  }

  admitted(run: CueMeshRunRecord): boolean {
    if (this.phase !== 'prepared' || !run || !['queued', 'running', 'completed'].includes(run.status) ||
        !this.matchesRun(run) || !this.ownsSelection() ||
        this.invalid || !this.replace({ status: 'admitted', context: 'none' })) {
      return this.finish(false);
    }
    this.runId = run.id;
    this.phase = 'admitted';
    return true;
  }

  observe(runId: string, event: Parameters<typeof nativeEngineMatch>[2]) {
    if (this.phase === 'finished' ||
        (event.event_type !== 'prompt.options.accepted' && event.event_type !== 'prompt.options.rejected')) return null;
    if (this.phase !== 'admitted') {
      this.invalid = true;
      return false;
    }
    if (runId !== this.runId || event.data?.run_id !== this.runId) return null;
    if (this.invalid || !this.ownsSelection() || !nativeEngineMatch(this.current, runId, event) ||
        event.seq === undefined || !Number.isSafeInteger(event.seq) || event.seq < 0) {
      this.invalid = true;
      return false;
    }
    // A replay of one event sequence is harmless. A second acceptance at a
    // different sequence is ambiguous even when the receipt fields agree.
    if (this.acceptedSeq === event.seq) return null;
    if (this.acceptedSeq !== undefined) {
      this.invalid = true;
      return false;
    }
    this.acceptedSeq = event.seq;
    return true;
  }

  finish(terminal: CueMeshRunRecord | false | null | undefined): boolean {
    if (this.phase === 'finished') return false;
    const active = activeTurns.get(this.current);
    if ((active && active !== this) || !ownsEngineTarget(this.current, this.owner)) {
      this.phase = 'finished';
      return false;
    }
    const verified = this.phase === 'admitted' && !this.invalid && this.acceptedSeq !== undefined &&
      this.ownsSelection() && !!terminal && typeof terminal !== 'boolean' && terminal.status === 'completed' &&
      this.matchesRun(terminal);
    this.phase = 'finished';
    // On a failed catalog check keep a fence at the exact newly created session.
    // Otherwise the next click could silently send through the original runtime.
    return this.replace({ owner: this.owner, status: verified ? 'confirmed' : 'unverified', context: 'none' }) && verified;
  }
}
