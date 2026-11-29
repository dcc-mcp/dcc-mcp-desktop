import { useMemo, type ReactNode } from 'react';
import { AgentThread, type AgentComposerTargets, type AgentPendingTurn } from '@auroraview/agent-ui';
import AgentAvatar from './Avatar';
import type { Message } from './client';

export type PendingTurn = AgentPendingTurn;

const labels = {
  history: 'CueMesh 对话记录', input: 'CueMesh 消息', placeholder: '描述任务，或用 @ 选择 DCC 实例…',
  send: '发送消息', stop: '停止', waiting: '等待首段回复', copy: '复制回复',
};

export default function CueMeshThread({ messages, pending, enabled, canCancel, onSend, onCancel, controls, targets,
  emptyLabel, emptyAvatar, renderAssistantExtension }: {
  messages: Message[];
  pending?: PendingTurn;
  enabled: boolean;
  canCancel: boolean;
  onSend: (content: string) => Promise<void>;
  onCancel: () => Promise<void>;
  controls: ReactNode;
  targets?: AgentComposerTargets;
  emptyLabel: string;
  emptyAvatar?: string | null;
  renderAssistantExtension?: (messageId: string) => ReactNode;
}) {
  const display = useMemo(() => messages.map((message) => ({
    ...message,
    source: message.context?.kind === 'dcc' && typeof message.context.attrs?.display_id === 'string'
      ? message.context.attrs.display_id : message.context?.app,
    content: message.role === 'assistant' ? visibleReply(message.content) : message.content,
  })), [messages]);

  return <AgentThread messages={display} pending={pending && { ...pending, text: visibleReply(pending.text) }}
    enabled={enabled} onSend={onSend} onCancel={canCancel ? onCancel : undefined}
    controls={controls} targets={targets} labels={labels} renderAssistantExtension={renderAssistantExtension}
    emptyState={<div className="cm-empty">
      <div className="cm-empty-icon" aria-hidden><AgentAvatar avatar={emptyAvatar} /></div>
      <h2>{emptyLabel}</h2>
    </div>} />;
}

function visibleReply(text: string) {
  const marker = text.indexOf('```dcc-plan');
  return marker < 0 ? text : text.slice(0, marker).trim();
}
