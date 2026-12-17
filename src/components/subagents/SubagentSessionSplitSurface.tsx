/**
 * Thin CueMesh + Zustand adapters wrapping `@auroraview/agent-ui/subagents`:
 * - `SubagentSessionSplitSurface` -> `AgentSubagentSessionPane`
 * - `SubagentsHeaderControl` -> `AgentSubagentHeaderControl`
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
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
  cancelSubagentRun,
  fetchRawSessionMessages,
  inspectSubagent,
  listSessionSubagents,
  sendSubagentFollowup,
  type SubagentChildSummary,
  type SubagentSessionMessage,
} from '../../api/cuemeshNextClient';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { RightTab } from '../../types/workbench';
import { RichMarkdown } from '../RichMarkdown';

const ZH_SUBAGENT_LABELS: Partial<AgentSubagentPaneLabels> = {
  operatorName: '操作者',
  modelVerifiedTrue: 'model_verified: true',
  modelVerifiedFalse: 'model_verified: false',
  driftAlertTitle: '已拦截静默模型降级（Model Drift Caught）',
  stopAction: '停止',
  refreshAction: '刷新',
  emptyTranscript: '子代理会话已建立，等待首条输出…',
  followupPlaceholder: '向子代理追发指令（不中断主对话）…',
  sendFollowup: '发送追问',
  sendingFollowup: '发送中…',
  tabTranscript: '会话轨迹',
  tabChanges: '变更',
  tabSources: '来源',
  subagentsPill: '子代理',
  subagentsHeading: '当前会话子代理',
  noSubagents: '暂无子代理。点击「派发」可在右侧分屏独立模型并行执行。',
  spawnButton: '派发',
  spawnSubmit: '分屏启动',
  spawnLabelPlaceholder: '子代理名称 (如 Laplace)',
  spawnModelPlaceholder: '独立模型 (如 gpt-6.1-terra)',
  spawnInstructionPlaceholder: '给该子代理的独立子任务…',
  openSplitAction: '分屏打开',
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
  const { showToast, openFileInRightPane, openBrowserTab, triggerDccDeepLink, setLightboxImageUrl } =
    useWorkbenchStore();

  const sessionId = tab.sessionId || '';
  const parentSessionId = tab.parentSessionId || '';

  const [child, setChild] = useState<SubagentChildSummary | null>(null);
  const [messages, setMessages] = useState<SubagentSessionMessage[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [cancelling, setCancelling] = useState(false);

  const loadState = useCallback(
    async (silent = false) => {
      if (!sessionId) return;
      if (!silent) setLoading(true);
      try {
        if (parentSessionId) {
          const data = await inspectSubagent(parentSessionId, sessionId);
          setChild(data.child || null);
          setMessages(Array.isArray(data.messages) ? data.messages : []);
        } else {
          const msgs = await fetchRawSessionMessages(sessionId);
          setMessages(msgs);
        }
        setError(null);
      } catch (err) {
        if (!silent) {
          setError(err instanceof Error ? err.message : String(err));
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [parentSessionId, sessionId],
  );

  useEffect(() => {
    void loadState(false);
    const id = window.setInterval(() => {
      void loadState(true);
    }, 2400);
    return () => window.clearInterval(id);
  }, [loadState]);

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
      await sendSubagentFollowup(parentSessionId, sessionId, { message: content });
      showToast(`已向子代理 ${worker.label} 追发指令`);
      await loadState(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setSending(false);
    }
  };

  const handleCancel = async () => {
    if (!parentSessionId || !sessionId) return;
    setCancelling(true);
    try {
      await cancelSubagentRun(parentSessionId, sessionId);
      showToast(`已停止子代理 ${worker.label}`);
      await loadState(false);
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
    } finally {
      setCancelling(false);
    }
  };

  return (
    <div
      data-testid={`subagent-split-surface-${sessionId}`}
      className="flex min-h-0 flex-1 flex-col bg-[var(--dcc-canvas)]"
    >
      <AgentSubagentSessionPane
        worker={worker}
        messages={mappedMessages}
        loading={loading}
        sending={sending}
        cancelling={cancelling}
        error={error}
        onRefresh={() => void loadState(false)}
        onCancel={parentSessionId ? handleCancel : undefined}
        onSendFollowup={parentSessionId ? handleSendFollowup : undefined}
        renderMessageContent={(msg) => (
          <RichMarkdown
            content={msg.content}
            onOpenFile={(fp) => void openFileInRightPane(fp)}
            onOpenWebLink={(url, title) => openBrowserTab(url, title)}
            onDccDeepLink={(uri) => void triggerDccDeepLink(uri)}
            onZoomImage={(url) => setLightboxImageUrl(url)}
          />
        )}
        labels={ZH_SUBAGENT_LABELS}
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
  const { cuemeshAgents, openSessionTab, showToast } = useWorkbenchStore();
  const [children, setChildren] = useState<SubagentChildSummary[]>([]);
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

  const refresh = useCallback(async () => {
    if (!parentSessionId) {
      setChildren([]);
      return;
    }
    try {
      const data = await listSessionSubagents(parentSessionId);
      setChildren(Array.isArray(data?.children) ? data.children : []);
    } catch {
      // Ignore if session has not been persisted on server yet
    }
  }, [parentSessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!parentSessionId) return null;

  const workers = children.map((c) => mapChildToWorker(c, parentSessionId));

  const handleOpenWorker = (worker: AgentSubagentWorker) => {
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
      });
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
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err));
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
