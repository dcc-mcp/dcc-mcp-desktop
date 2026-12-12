import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAui } from '@assistant-ui/react';
import { AgentThread, type AgentComposerSkills, type AgentComposerTargets, type AgentPendingTurn } from '@auroraview/agent-ui';
import type { Message } from './client';
import type { ChatDraft } from './chatRequests';
import { ConversationReply, ComposerHint } from '../../../vendor/conversation/Reply';
import VoiceInput from './VoiceInput';

export type PendingTurn = AgentPendingTurn;

const labels = {
  history: 'CueMesh 对话记录', input: 'CueMesh 消息',
  send: '发送消息', stop: '停止', waiting: '等待首段回复', copy: '复制回复',
};

function ComposerDraft({ draft, onApplied }: { draft: ChatDraft; onApplied: (draft: ChatDraft) => void }) {
  const { composer } = useAui();
  const applied = useRef<ChatDraft | undefined>(undefined);
  useEffect(() => {
    if (applied.current === draft) return;
    applied.current = draft;
    const text = composer.getState().text;
    composer.setText(text.trim() ? `${text}\n\n${draft.prompt}` : draft.prompt);
    onApplied(draft);
  }, [composer, draft, onApplied]);
  return null;
}

export default function CueMeshThread({ messages, pending, enabled, inputEnabled, canCancel, onSend, onCancel, controls, targets, skills, draft, onDraftApplied,
  emptyLabel, emptyAvatar, agentActionMessageId, subagentMessageIds, generatedSkillIds, renderReference, renderAssistantExtension, activity }: {
  messages: Message[];
  pending?: PendingTurn;
  enabled: boolean;
  inputEnabled?: boolean;
  canCancel: boolean;
  onSend: (content: string) => Promise<void>;
  onCancel: () => Promise<void>;
  controls: ReactNode;
  targets?: AgentComposerTargets;
  skills?: AgentComposerSkills;
  draft?: ChatDraft;
  onDraftApplied: (draft: ChatDraft) => void;
  emptyLabel: string;
  emptyAvatar: ReactNode;
  agentActionMessageId?: string;
  subagentMessageIds?: ReadonlySet<string>;
  generatedSkillIds: ReadonlyMap<string, unknown>;
  renderReference?: (id: string) => ReactNode;
  renderAssistantExtension?: (messageId: string) => ReactNode;
  activity?: ReactNode;
}) {
  const [waitingLong, setWaitingLong] = useState(false);
  const pendingKey = pending?.key;
  const hasReply = !!pending?.text;
  useEffect(() => {
    setWaitingLong(false);
    if (!pendingKey || hasReply) return;
    const timer = window.setTimeout(() => setWaitingLong(true), 30_000);
    return () => window.clearTimeout(timer);
  }, [pendingKey, hasReply]);
  const placeholder = targets && skills ? '描述任务，输入 @ 选择实例或 $ 选择 Skill…'
    : targets ? '描述任务，或输入 @ 选择 DCC 实例…'
      : skills ? '描述任务，或输入 $ 选择 Skill…' : '描述任务…';
  const references = useMemo(() => {
    const byMessage = new Map<string, string>();
    for (const message of messages) {
      const id = message.context?.attrs?.reference_image_id;
      if (message.role === 'user' && typeof id === 'string' && id) byMessage.set(message.id, id);
    }
    return byMessage;
  }, [messages]);
  const display = useMemo(() => messages.map((message) => ({
    ...message,
    source: message.context?.kind === 'dcc' && typeof message.context.attrs?.display_id === 'string'
      ? message.context.attrs.display_id : message.context?.app,
    content: message.role === 'assistant'
      ? visibleReply(message.content, message.id === agentActionMessageId, generatedSkillIds.has(message.id), subagentMessageIds?.has(message.id)) : message.content,
  })), [messages, agentActionMessageId, generatedSkillIds, subagentMessageIds]);

  return <AgentThread Reply={ConversationReply} messages={display} pending={pending && { ...pending, text: visibleReply(pending.text) }}
    enabled={enabled} inputEnabled={inputEnabled} onSend={onSend} onCancel={canCancel ? onCancel : undefined}
    controls={<>{draft && <ComposerDraft draft={draft} onApplied={onDraftApplied} />}{!controls && <ComposerHint />}{controls}<VoiceInput disabled={!enabled || !!pending} /></>}
    targets={targets} skills={skills} labels={{ ...labels, placeholder,
      waiting: hasReply ? '正在回复' : waitingLong ? '暂未收到回复，Agent 可能仍在执行；可随时停止。' : labels.waiting }}
    renderUserExtension={messageId => {
      const id = references.get(messageId);
      return id && renderReference?.(id);
    }}
    renderAssistantExtension={renderAssistantExtension} status={activity}
    emptyState={<div className="cm-empty">
      <div className="cm-empty-icon" aria-hidden>{emptyAvatar}</div>
      <h2>{emptyLabel}</h2>
    </div>} />;
}

function visibleReply(text: string, hasAgentAction = false, hasSkill = false, hasSubagents = false) {
  const markers = [
    text.indexOf('```dcc-plan'),
    hasAgentAction ? text.search(/^```(?:cuemesh-agent|cuemesh-handoff)\b/m) : -1,
    hasSkill ? text.search(/^```cuemesh-skill\b/m) : -1,
    hasSubagents ? text.search(/^```cuemesh-subagents\b/m) : -1,
  ].filter((marker) => marker >= 0);
  return markers.length ? text.slice(0, Math.min(...markers)).trim() : text;
}
