import { createContext, Fragment, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useAui, useAuiEvent, useAuiState } from '@assistant-ui/react';
import { AgentAttachmentList, AgentThread, type AgentComposerSkills, type AgentComposerTargets, type AgentPendingTurn } from '@auroraview/agent-ui';
import type { ReplySource } from '../../../lib/chatTranscript';
import type { PersonaState } from '../../../vendor/conversation/Persona';
import { isBusyActivity } from '../../../lib/assistantExecution';
import { ActivityTraceDisclosure } from '../../../components/chat/ActivityTraceDisclosure';
import type { Message } from './client';
import type { ChatDraft } from './chatRequests';
import { ConversationReply, ComposerHint, type ReplyProps } from '../../../vendor/conversation/Reply';
import { Gallery } from '../../../vendor/conversation/Gallery';
import type { Picture, PublishedImage } from '../../../vendor/conversation/images';
import { chatPictures, sessionImageIds } from '../../../lib/conversationMedia';
import { fileCard, restoredFiles } from '../../../lib/chatAttachments';
import VoiceInput from './VoiceInput';

export type PendingTurn = AgentPendingTurn & {
  images?: readonly PublishedImage[];
  replySource?: ReplySource;
  inputMessage?: Pick<Message, 'images' | 'context'>;
};

const ThreadPictures = createContext<ReadonlyMap<string, readonly Picture[]>>(new Map());
const PendingPhase = createContext<PersonaState | undefined>(undefined);

function DesktopReply(props: ReplyProps) {
  const id = useAuiState((state) => state.message.id);
  const pictures = useContext(ThreadPictures).get(id);
  const phase = useContext(PendingPhase) ?? (props.text ? 'speaking' : 'thinking');
  return <>
    <ConversationReply {...props} pictures={pictures} waiting="" showActivityDots={isBusyActivity(phase)} />
    {props.running && <ActivityTraceDisclosure runKey={id} activity={phase} streaming
      steps={[]} pendingLabel={phase === 'thinking' ? props.waiting : undefined} />}
  </>;
}

function Author({ render }: { render: (running: boolean) => ReactNode }) {
  const running = useAuiState((state) => state.message.status?.type === 'running');
  return render(running);
}

const labels = {
  history: 'CueMesh 对话记录', input: 'CueMesh 消息',
  send: '发送消息', stop: '停止', waiting: '等待首段回复', copy: '复制回复',
};

function ComposerDraft({ draft, onApplied, onCleared }: {
  draft?: ChatDraft;
  onApplied: (draft: ChatDraft) => void;
  onCleared: () => void;
}) {
  const { composer } = useAui();
  const applied = useRef<ChatDraft | undefined>(undefined);
  useAuiEvent('composer.textChange', ({ origin, text, messageId }) => {
    // Sending detaches the text before onSend. A failed send can return it.
    if (messageId === undefined && origin !== 'send' && origin !== 'return' && !text.trim()) onCleared();
  });
  useEffect(() => {
    if (applied.current === draft) return;
    applied.current = draft;
    if (!draft) return;
    const text = composer.getState().text;
    composer.setText(text.trim() ? `${text}\n\n${draft.prompt}` : draft.prompt);
    onApplied(draft);
  }, [composer, draft, onApplied]);
  return null;
}

export default function CueMeshThread({ messages, pending, enabled, inputEnabled, canCancel, onSend, onCancel, controls, targets, skills, draft, onDraftApplied, onDraftCleared,
  pendingPhase, emptyLabel, emptyAvatar, renderAuthor, agentActionMessageId, subagentMessageIds, generatedSkillIds, renderReference, renderAssistantExtension, activity }: {
  messages: Message[];
  pending?: PendingTurn;
  pendingPhase?: PersonaState;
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
  onDraftCleared: () => void;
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
  const inputMessage = pending?.inputMessage;
  const references = useMemo(() => {
    const byMessage = new Map<string, Pick<Message, 'images' | 'context'>>();
    for (const message of messages) if (message.role === 'user') byMessage.set(message.id, message);
    if (pendingKey && inputMessage) byMessage.set(pendingKey + '-user', inputMessage);
    return byMessage;
  }, [messages, pendingKey, inputMessage]);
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
      if (message.images?.length) result.set(message.id, chatPictures(message.images));
    }
    return result;
  }, [messages]);
  const pendingImages = pending?.images;
  const pictures = useMemo(() => {
    if (!pendingKey || !pendingImages) return historyPictures;
    return new Map(historyPictures).set(pendingKey + '-assistant', chatPictures(pendingImages));
  }, [historyPictures, pendingKey, pendingImages]);

  return <PendingPhase.Provider value={pendingPhase}><ThreadPictures.Provider value={pictures}><AgentThread Reply={DesktopReply}
    assistantIdentity={renderAuthor && <Author render={renderAuthor} />} messages={display} pending={pending && { ...pending, text: visibleReply(pending.text) }}
    enabled={enabled} inputEnabled={inputEnabled} onSend={onSend} onCancel={canCancel ? onCancel : undefined}
    controls={<>
      <ComposerDraft draft={draft} onApplied={onDraftApplied} onCleared={onDraftCleared} />
      {!controls && <ComposerHint />}{controls}
    </>}
    composerActions={<VoiceInput disabled={!enabled || !!pending} />}
    targets={targets} skills={skills} labels={{ ...labels, placeholder,
      waiting: hasReply ? '正在回复' : waitingLong ? '暂未收到回复，Agent 可能仍在执行；可随时停止。' : labels.waiting }}
    renderUserExtension={messageId => {
      const message = references.get(messageId);
      if (!message) return null;
      const attrs = message.context?.attrs;
      const files = restoredFiles(attrs);
      const images = pictures.get(messageId) ?? chatPictures(message.images);
      const ids = sessionImageIds(attrs);
      return <>
        {images.length > 0 && <Gallery pictures={images} />}
        {ids.filter(id => !images.some(picture => picture.id === id))
          .map(id => <Fragment key={id}>{renderReference?.(id)}</Fragment>)}
        {files.length > 0 && <AgentAttachmentList attachments={files.map(fileCard)} compact />}
      </>;
    }}
    renderAssistantExtension={renderAssistantExtension} status={activity}
    emptyState={<div className="cm-empty">
      <div className="cm-empty-icon" aria-hidden>{emptyAvatar}</div>
      <h2>{emptyLabel}</h2>
    </div>} /></ThreadPictures.Provider></PendingPhase.Provider>;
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
