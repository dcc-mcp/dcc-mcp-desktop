import { createContext, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAui, useAuiState } from '@assistant-ui/react';
import { AgentThread, type AgentComposerSkills, type AgentComposerTargets, type AgentPendingTurn } from '@auroraview/agent-ui';
import type { Message } from './client';
import type { ChatDraft } from './chatRequests';
import { ConversationReply, ComposerHint, type ReplyProps } from '../../../vendor/conversation/Reply';
import { Gallery } from '../../../vendor/conversation/Gallery';
import { publishedPictures, type Picture, type PublishedImage } from '../../../vendor/conversation/images';
import VoiceInput from './VoiceInput';

export type PendingTurn = AgentPendingTurn & { images?: readonly PublishedImage[] };

const ThreadPictures = createContext<ReadonlyMap<string, readonly Picture[]>>(new Map());

function DesktopReply(props: ReplyProps) {
  const id = useAuiState((state) => state.message.id);
  const pictures = useContext(ThreadPictures).get(id);
  return <ConversationReply {...props} pictures={pictures} />;
}

function Author({ render }: { render: (running: boolean) => ReactNode }) {
  const running = useAuiState((state) => state.message.status?.type === 'running');
  return render(running);
}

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
  emptyLabel, emptyAvatar, renderAuthor, agentActionMessageId, subagentMessageIds, generatedSkillIds, renderReference, renderAssistantExtension, activity }: {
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
  renderAuthor?: (running: boolean) => ReactNode;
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

  const historyPictures = useMemo(() => {
    const result = new Map<string, readonly Picture[]>();
    for (const message of messages) {
      if (message.images?.length) result.set(message.id, publishedPictures(message.images));
    }
    return result;
  }, [messages]);
  const pendingImages = pending?.images;
  const pictures = useMemo(() => {
    if (!pendingKey || !pendingImages) return historyPictures;
    return new Map(historyPictures).set(pendingKey + '-assistant', publishedPictures(pendingImages));
  }, [historyPictures, pendingKey, pendingImages]);

  return <ThreadPictures.Provider value={pictures}><AgentThread Reply={DesktopReply}
    assistantIdentity={renderAuthor && <Author render={renderAuthor} />} messages={display} pending={pending && { ...pending, text: visibleReply(pending.text) }}
    enabled={enabled} inputEnabled={inputEnabled} onSend={onSend} onCancel={canCancel ? onCancel : undefined}
    controls={<>{draft && <ComposerDraft draft={draft} onApplied={onDraftApplied} />}{!controls && <ComposerHint />}{controls}</>}
    composerActions={<VoiceInput disabled={!enabled || !!pending} />}
    targets={targets} skills={skills} labels={{ ...labels, placeholder,
      waiting: hasReply ? '正在回复' : waitingLong ? '暂未收到回复，Agent 可能仍在执行；可随时停止。' : labels.waiting }}
    renderUserExtension={messageId => {
      const id = references.get(messageId);
      const images = pictures.get(messageId);
      return images?.length ? <Gallery pictures={images} /> : id && renderReference?.(id);
    }}
    renderAssistantExtension={renderAssistantExtension} status={activity}
    emptyState={<div className="cm-empty">
      <div className="cm-empty-icon" aria-hidden>{emptyAvatar}</div>
      <h2>{emptyLabel}</h2>
    </div>} /></ThreadPictures.Provider>;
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
