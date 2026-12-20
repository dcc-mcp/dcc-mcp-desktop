/**
 * Thin CueMesh + Zustand adapters wrapping `@auroraview/agent-ui/subagents`:
 * - `SubagentSessionSplitSurface` -> `AgentSubagentSessionPane`
 * - `SubagentsHeaderControl` -> `AgentSubagentHeaderControl`
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import {
  AgentSubagentHeaderControl,
  AgentSubagentSessionPane,
  type AgentSubagentAgentOption,
  type AgentSubagentMessage,
  type AgentSubagentPaneLabels,
  type AgentSubagentSpawnDraft,
  type AgentSubagentWorker,
} from '@auroraview/agent-ui/subagents';
import {
  assignSubagent,
  bindSubagentConnection,
  fetchRawSessionMessages,
  inspectSubagent,
  sendSubagentFollowup,
  type SubagentChildSummary,
  type SubagentSessionMessage,
} from '../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab } from '../../types/workbench';
import { RichMarkdown } from '../RichMarkdown';
import { DurableHandoffList } from '../handoffs/DurableHandoffList';
import { refreshSubagentRoster, useSubagentRoster } from './useSubagentRoster';
import { useSubagentStop } from './useSubagentStop';

const ZH_SUBAGENT_LABELS: Partial<AgentSubagentPaneLabels> = {
  operatorName: '操作者',
  modelVerifiedTrue: 'model_verified: true',
  modelVerifiedFalse: 'model_verified: false',
  driftAlertTitle: '模型降级已拦截',
  refreshAction: '刷新',
  emptyTranscript: '等待子代理输出…',
  followupPlaceholder: '追发子代理指令…',
  sendFollowup: '发送',
  sendingFollowup: '发送中…',
  tabTranscript: '轨迹',
  tabChanges: '变更',
  tabSources: '来源',
  subagentsPill: '子代理',
  subagentsHeading: '子代理',
  noSubagents: '暂无子代理，可派发独立模型分屏并行执行。',
  spawnButton: '派发',
  spawnSubmit: '派发',
  spawnLabelPlaceholder: '名称 (如 Laplace)',
  spawnModelPlaceholder: '模型 (如 gpt-6.1-terra)',
  spawnInstructionPlaceholder: '独立子任务指令…',
  openSplitAction: '分屏',
};

function mapChildToWorker(
  child: SubagentChildSummary,
  parentSessionId: string,
): AgentSubagentWorker {
  return {
    sessionId: child.session_id,
    parentSessionId,
    agentId: child.agent_id,
    label: child.label,
    role: child.role ?? null,
    status: child.status || 'idle',
    runId: child.run_id || null,
    requestedModel: child.requested_model ?? null,
    requestedEffort: child.requested_effort ?? null,
    actualModel: child.actual_model ?? null,
    modelVerified: child.model_verified ?? null,
  };
}

export function SubagentSessionSplitSurface({ tab }: { tab: RightTab }) {
  // React can reuse the split pane when switching tabs. Keep its draft and
  // all in-flight reads bound to exactly one parent and child.
  return <SubagentPane key={JSON.stringify([tab.parentSessionId, tab.sessionId])} tab={tab} />;
}

function SubagentPane({ tab }: { tab: RightTab }) {
  const { t } = useTranslation();
  const { showToast, openFileInRightPane, openBrowserTab, triggerDccDeepLink, setLightboxImageUrl } =
    useWorkbenchStore();

  const sessionId = tab.sessionId || '';
  const parentSessionId = tab.parentSessionId || '';

  const [child, setChild] = useState<SubagentChildSummary | null>(null);
  const [messages, setMessages] = useState<SubagentSessionMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [sameConnection] = useState(bindSubagentConnection);
  const mounted = useRef(false);
  const current = useCallback(() => mounted.current && sameConnection(), [sameConnection]);
  const inspection = useRef<symbol | null>(null);

  const loadState = useCallback(
    async (silent = false) => {
      if (!mounted.current || !sessionId || (silent && inspection.current)) return;
      const request = Symbol();
      inspection.current = request;
      if (!silent) setLoading(true);
      try {
        if (parentSessionId) {
          const data = await inspectSubagent(parentSessionId, sessionId, current);
          if (inspection.current !== request) return;
          setChild(data.child);
          setMessages(data.messages);
        } else {
          const msgs = await fetchRawSessionMessages(sessionId);
          if (inspection.current !== request) return;
          setMessages(msgs);
        }
        setError(null);
      } catch {
        if (inspection.current !== request) return;
        setChild(null);
        setMessages([]);
        setError(t(sameConnection() ? 'subagentControl.unavailable' : 'subagentControl.changed'));
      } finally {
        if (inspection.current === request) {
          inspection.current = null;
          if (!silent) setLoading(false);
        }
      }
    },
    [current, parentSessionId, sameConnection, sessionId, t],
  );

  useEffect(() => {
    mounted.current = true;
    void loadState(false);
    const id = window.setInterval(() => {
      void loadState(true);
    }, 2400);
    return () => {
      mounted.current = false;
      inspection.current = null;
      window.clearInterval(id);
    };
  }, [loadState]);

  const { stop, cancelling, awaiting } = useSubagentStop(parentSessionId, child, current, loadState);

  const worker = useMemo<AgentSubagentWorker>(
    () => ({
      sessionId,
      parentSessionId: parentSessionId || null,
      agentId: child?.agent_id || tab.agentId || 'subagent',
      label: child?.label || tab.subagentLabel || tab.title,
      role: child?.role || tab.subagentRole || null,
      status: child?.status || 'idle',
      runId: child?.run_id || null,
      requestedModel: child?.requested_model || tab.requestedModel || null,
      requestedEffort: child?.requested_effort || tab.requestedEffort || null,
      actualModel: child?.actual_model || null,
      modelVerified: child?.model_verified ?? null,
    }),
    [child, parentSessionId, sessionId, tab],
  );

  const mappedMessages = useMemo<AgentSubagentMessage[]>(
    () =>
      messages.map((m) => ({
        id: m.id,
        role: m.role,
        content: m.content || '',
        seq: m.seq,
        createdAt: m.created_at,
      })),
    [messages],
  );

  const handleSendFollowup = async (content: string) => {
    if (!parentSessionId || !sessionId) return;
    setSending(true);
    try {
      await sendSubagentFollowup(parentSessionId, sessionId, { message: content }, current);
      if (!current()) return;
      refreshSubagentRoster(parentSessionId);
      showToast(`已向子代理 ${worker.label} 追发指令`);
      await loadState(false);
    } catch (err) {
      if (mounted.current) showToast(sameConnection() && err instanceof Error ? err.message : t('subagentControl.changed'));
    } finally {
      setSending(false);
    }
  };

  const handleCancel = () => {
    if (!sameConnection()) {
      showToast(t('subagentControl.changed'));
      return loadState();
    }
    return stop();
  };

  return (
    <div
      data-testid={`subagent-split-surface-${sessionId}`}
      className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]"
    >
      {parentSessionId && sameConnection() && (
        <div className="shrink-0 px-3 pt-2">
          <DurableHandoffList
            sessionId={parentSessionId}
            includeCrossHost
            compact
            onCopySnapshotDigest={(digest) => {
              void navigator.clipboard?.writeText(digest).catch(() => undefined);
              showToast(`Copied snapshot digest ${digest.slice(0, 8)}`);
            }}
          />
        </div>
      )}
      <AgentSubagentSessionPane
        worker={worker}
        messages={mappedMessages}
        loading={loading}
        sending={sending}
        cancelling={cancelling}
        error={error}
        onRefresh={() => void loadState(false)}
        onCancel={parentSessionId && child?.run_id ? handleCancel : undefined}
        onSendFollowup={parentSessionId && child ? handleSendFollowup : undefined}
        renderMessageContent={(msg) => (
          <RichMarkdown
            content={msg.content}
            onOpenFile={(fp) => void openFileInRightPane(fp)}
            onOpenWebLink={(url, title) => openBrowserTab(url, title)}
            onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
            onZoomImage={(url) => setLightboxImageUrl(url)}
          />
        )}
        labels={{
          ...ZH_SUBAGENT_LABELS,
          stopAction: t(awaiting ? 'subagentControl.waiting'
            : child?.status === 'queued' ? 'subagentControl.cancelQueued' : 'subagentControl.stop'),
        }}
        className="flex-1"
      />
    </div>
  );
}

export function SubagentsHeaderControl({
  parentSessionId,
}: {
  parentSessionId: string | null | undefined;
}) {
  return parentSessionId
    ? <SubagentRoster key={parentSessionId} parentSessionId={parentSessionId} />
    : null;
}

function SubagentRoster({ parentSessionId }: { parentSessionId: string }) {
  const { t } = useTranslation();
  const { cuemeshAgents, openSessionTab, showToast } = useWorkbenchStore();
  const [sameConnection] = useState(bindSubagentConnection);
  const mounted = useRef(false);
  const current = useCallback(() => mounted.current && sameConnection(), [sameConnection]);
  useEffect(() => {
    mounted.current = true;
    return () => { mounted.current = false; };
  }, []);
  const children = useSubagentRoster(parentSessionId, current);
  const [busy, setBusy] = useState(false);

  const availableAgents = useMemo<AgentSubagentAgentOption[]>(
    () =>
      cuemeshAgents
        .filter((a) => a.can_chat !== false)
        .map((a) => ({
          id: a.id,
          name: a.name || a.id,
          defaultModel: a.model || undefined,
        })),
    [cuemeshAgents],
  );

  const workers = children.map((c) => mapChildToWorker(c, parentSessionId));

  const handleOpenWorker = (worker: AgentSubagentWorker) => {
    if (!current()) return showToast(t('subagentControl.changed'));
    openSessionTab({
      sessionId: worker.sessionId,
      parentSessionId,
      agentId: worker.agentId,
      label: worker.label,
      role: worker.role || undefined,
      model: worker.requestedModel || undefined,
      effort: worker.requestedEffort || undefined,
    });
  };

  const handleSpawnWorker = async (draft: AgentSubagentSpawnDraft) => {
    setBusy(true);
    try {
      const created = await assignSubagent(parentSessionId, {
        key: `ui-${Date.now().toString(36)}`,
        agent_id: draft.agentId,
        label: draft.label,
        task: draft.instruction,
        model: draft.requestedModel || undefined,
        effort: draft.requestedEffort || undefined,
        strict_model: Boolean(draft.requestedModel),
        open_in_pane: true,
      }, current);
      if (!current()) return;
      openSessionTab({
        sessionId: created.session_id,
        parentSessionId,
        agentId: created.agent_id,
        label: created.label,
        role: created.role || 'worker',
        model: created.requested_model || undefined,
        effort: created.requested_effort || undefined,
      });
      showToast(`已在右侧分屏拉起子代理 ${created.label}`);
      refreshSubagentRoster(parentSessionId);
    } catch (err) {
      if (mounted.current) showToast(sameConnection() && err instanceof Error ? err.message : t('subagentControl.changed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <AgentSubagentHeaderControl
      workers={workers}
      availableAgents={availableAgents}
      busy={busy}
      onOpenWorker={handleOpenWorker}
      onSpawnWorker={handleSpawnWorker}
      labels={ZH_SUBAGENT_LABELS}
    />
  );
}
