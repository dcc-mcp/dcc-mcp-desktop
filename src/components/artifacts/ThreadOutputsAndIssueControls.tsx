/**
 * Thin CueMesh + Zustand header controls wrapping `@auroraview/agent-ui/deliverables`:
 * - `ThreadIssueHeaderPill` -> `AgentThreadIssuePill`
 * - `ThreadOutputsHeaderControl` -> `AgentThreadOutputsPopover`
 */

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AgentThreadIssuePill,
  AgentThreadOutputsPopover,
  type AgentBoundIssueSummary,
  type AgentDeliverableItem,
  type AgentDeliverableLabels,
} from '@auroraview/agent-ui/deliverables';
import {
  bindSessionToIssue,
  createIssue,
  listIssues,
  listSessionOutputs,
  type IssueRecord,
  type OutputAssetKind,
  type OutputAssetRecord,
} from '../../api/cuemeshNextClient';
import { resolvePreviewableMediaUrl } from '../RichMarkdown';
import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import type { ChatTurn } from '../../types/workbench';

const ZH_HEADER_LABELS: Partial<AgentDeliverableLabels> = {
  outputsPillLabel: '产物',
  outputsPopoverTitle: '本线程构建产物',
  openLibraryAction: '全局资源库 →',
  noOutputsHint: '本对话暂无此类产物',
  searchPlaceholder: '搜索本对话生成的视频、截图…',
  previewAction: '预览',
  jumpToTurnAction: '定位',
  issuePillEmpty: '工单',
  issuePopoverTitle: '会话工单绑定',
  openBoardAction: '工单看板',
  convertToIssueAction: '一键将当前对话转为 CM 工单',
  bindExistingHeading: '绑定到已有工单',
  sessionsCountLabel: '子代理',
  prsCountLabel: 'PR',
  artifactsCountLabel: '产物',
};

function safeIsoDate(raw?: string | number | null): string {
  if (raw != null && raw !== '') {
    const d = new Date(raw);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }
  return new Date().toISOString();
}

function toIssueSummary(iss: IssueRecord): AgentBoundIssueSummary {
  return {
    id: iss.id,
    key: iss.key,
    title: iss.title,
    status: iss.raw_status || iss.status_state,
    sessionsCount: iss.bound_sessions.length,
    prsCount: iss.linked_prs.length,
    artifactsCount: iss.linked_artifacts.length,
  };
}

export function ThreadIssueHeaderPill({
  sessionId,
  threadTitle,
  agentId,
}: {
  sessionId?: string | null;
  threadTitle?: string;
  agentId?: string | null;
}) {
  const { setRailView, showToast } = useWorkbenchStore();
  const [boundIssue, setBoundIssue] = useState<IssueRecord | null>(null);
  const [recentIssues, setRecentIssues] = useState<IssueRecord[]>([]);
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(async () => {
    if (!sessionId) {
      setBoundIssue(null);
      return;
    }
    try {
      const [boundRes, allRes] = await Promise.all([
        listIssues({ session_id: sessionId, limit: 5 }),
        listIssues({ limit: 12 }),
      ]);
      setBoundIssue(boundRes.items[0] ?? null);
      setRecentIssues(allRes.items || []);
    } catch {
      // Offline or local-only thread
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  if (!sessionId) return null;

  const handleCreateIssue = async () => {
    setBusy(true);
    try {
      const res = await createIssue({
        title: (threadTitle || '主对话任务工单').slice(0, 120),
        priority: 'high',
        status: 'in_progress',
        session_binding: {
          session_id: sessionId,
          agent_id: agentId || 'claude-code',
          relation: 'primary',
          state: 'working',
          bound_at: new Date().toISOString(),
        },
        source_surface: 'desktop',
      });
      setBoundIssue(res.issue);
      showToast(`已创建并绑定工单 ${res.issue.key}`);
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '创建工单失败');
    } finally {
      setBusy(false);
    }
  };

  const handleBindIssue = async (target: AgentBoundIssueSummary) => {
    setBusy(true);
    try {
      const res = await bindSessionToIssue(target.id, {
        session_id: sessionId,
        agent_id: agentId || 'claude-code',
        relation: 'primary',
      });
      setBoundIssue(res.issue);
      showToast(`当前会话已绑定到工单 ${res.issue.key}`);
      await refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : '绑定工单失败');
    } finally {
      setBusy(false);
    }
  };

  return (
    <AgentThreadIssuePill
      boundIssue={boundIssue ? toIssueSummary(boundIssue) : null}
      recentIssues={recentIssues.slice(0, 8).map(toIssueSummary)}
      busy={busy}
      onCreateIssue={handleCreateIssue}
      onBindIssue={handleBindIssue}
      onOpenTracker={() => setRailView('work')}
      labels={ZH_HEADER_LABELS}
    />
  );
}

export function ThreadOutputsHeaderControl({
  sessionId,
  turns,
  onJumpToTurn,
}: {
  sessionId?: string | null;
  turns: ChatTurn[];
  onJumpToTurn: (target: { turnAnchor?: string; turnIndex?: number }) => void;
}) {
  const { openFileInRightPane, setRailView } = useWorkbenchStore();
  const [serverItems, setServerItems] = useState<OutputAssetRecord[]>([]);

  const refresh = useCallback(async () => {
    if (!sessionId) {
      setServerItems([]);
      return;
    }
    try {
      const res = await listSessionOutputs(sessionId, { include_subagents: true, limit: 80 });
      setServerItems(res.items || []);
    } catch {
      setServerItems([]);
    }
  }, [sessionId]);

  useEffect(() => {
    void refresh();
  }, [refresh, turns.length]);

  const items = useMemo<AgentDeliverableItem[]>(() => {
    const map = new Map<string, AgentDeliverableItem>();
    for (const item of serverItems) {
      const resolvedMedia = resolvePreviewableMediaUrl(item.path);
      const previewUrl =
        item.preview_url ||
        (typeof resolvedMedia === 'string' ? resolvedMedia : resolvedMedia?.url || null);
      map.set(item.path, {
        id: item.id,
        kind: item.kind,
        title: item.title,
        path: item.path,
        previewUrl,
        snippet: item.snippet ?? null,
        createdAt: item.created_at ?? null,
        sizeBytes: item.size_bytes ?? null,
        durationMs: item.duration_ms ?? null,
        sessionId: item.session_id ?? null,
        parentSessionId: item.parent_session_id ?? null,
        messageId: item.message_id ?? null,
        turnIndex: item.turn_index ?? null,
        agentId: item.agent_id ?? null,
        issueKey: item.issue_key ?? null,
      });
    }
    turns.forEach((turn, idx) => {
      const text = `${turn.replyMarkdown || ''} ${turn.userText || ''}`;
      const matches = text.match(
        /(?:\/artifacts\/|https?:\/\/|file:\/\/\/)[^\s)"'`<>]+\.(?:mp4|webm|mov|png|jpe?g|webp|gif|glb|usd|fbx|blend|html|pdf)/gi,
      );
      if (!matches) return;
      for (const raw of matches) {
        if (map.has(raw)) continue;
        const clean = raw.split(/[?#]/)[0];
        const title = clean.split(/[\\/]/).pop() || clean;
        const ext = (clean.split('.').pop() || '').toLowerCase();
        const kind: OutputAssetKind = ['mp4', 'webm', 'mov'].includes(ext)
          ? 'video'
          : ['png', 'jpg', 'jpeg', 'webp', 'gif'].includes(ext)
            ? 'image'
            : ['glb', 'usd', 'fbx', 'blend'].includes(ext)
              ? 'model3d'
              : ext === 'html'
                ? 'space'
                : 'document';
        const resolvedMedia = resolvePreviewableMediaUrl(raw);
        const previewUrl =
          typeof resolvedMedia === 'string'
            ? resolvedMedia
            : resolvedMedia?.url || raw;
        map.set(raw, {
          id: `turn_${turn.id}_${title}`,
          kind,
          title,
          path: raw,
          previewUrl,
          sessionId: sessionId || null,
          messageId: turn.runId || turn.id,
          turnIndex: idx,
          snippet: (turn.replyMarkdown || turn.userText || '').slice(0, 96),
          createdAt: safeIsoDate(turn.timestamp),
        });
      }
    });
    return Array.from(map.values());
  }, [serverItems, turns, sessionId]);

  return (
    <AgentThreadOutputsPopover
      items={items}
      onPreview={(item) => void openFileInRightPane(item.previewUrl || item.path, item.title)}
      onJumpToTurn={(item) =>
        onJumpToTurn({
          turnAnchor: item.messageId || undefined,
          turnIndex: typeof item.turnIndex === 'number' ? item.turnIndex : undefined,
        })
      }
      onOpenLibrary={() => setRailView('files')}
      labels={ZH_HEADER_LABELS}
    />
  );
}
