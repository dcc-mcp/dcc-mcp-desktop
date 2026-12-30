import type { SessionModelCatalog } from '../types/workbench';
import type { WorkbenchState } from './useWorkbenchStore';

// One explicit composer submit may wait for this write. Never queue a later
// action, replay a request, or carry approval across a change of destination.
export class SessionChoice {
  private claimed = false;
  private settle!: (confirmed: SessionModelCatalog | undefined) => void;
  private readonly result = new Promise<SessionModelCatalog | undefined>(resolve => { this.settle = resolve; });

  constructor(
    private readonly request: number,
    private readonly thread: string,
    private readonly session: string,
    private readonly agent: string,
  ) {}

  finish(confirmed?: SessionModelCatalog) {
    this.settle(confirmed);
  }

  private matches(state: WorkbenchState) {
    const thread = state.threads.find(row => row.id === this.thread);
    return state.cuemeshOnline && !state.runtimeChangePending && state.modelCatalogRequestId === this.request &&
      state.activeAgentId === this.agent && state.activeThreadId === this.thread &&
      thread?.agentId === this.agent && thread.cuemeshSessionId === this.session && !thread.isDraft &&
      !thread.running && !thread.runReview && !thread.activeRunId && !state.pendingApprovalsBySession[this.session]?.length;
  }

  async wait(before: WorkbenchState, read: () => WorkbenchState, owns: () => boolean) {
    if (this.claimed || !this.matches(before) || !owns() || before.pendingModelWrite !== this.agent ||
        !before.composerText.trim() || before.composerVoiceMeta || before.activeBoundDccId ||
        before.pendingDccRefs.length) return false;
    this.claimed = true;
    const confirmed = await this.result;
    const now = read();
    return !!confirmed && now.modelCatalog === confirmed && !confirmed.unconfirmed && !now.pendingModelWrite &&
      this.matches(now) && owns() && now.railView === before.railView && now.workspaceMode === before.workspaceMode &&
      now.composerRevision[this.thread] === before.composerRevision[this.thread] &&
      now.composerText === before.composerText && !now.composerVoiceMeta && !now.activeBoundDccId &&
      now.permissionMode === before.permissionMode && now.persistentMode === before.persistentMode &&
      now.implicitPermissionMode === before.implicitPermissionMode && now.pendingImages === before.pendingImages &&
      now.pendingFiles === before.pendingFiles && now.quotedSelection === before.quotedSelection &&
      now.pendingFeedRefs === before.pendingFeedRefs && now.pendingThreadRefs === before.pendingThreadRefs &&
      now.pendingSkillIds === before.pendingSkillIds && now.pendingScopedSkills === before.pendingScopedSkills &&
      now.pendingDccRefs === before.pendingDccRefs && now.pendingDccBindings === before.pendingDccBindings;
  }
}
