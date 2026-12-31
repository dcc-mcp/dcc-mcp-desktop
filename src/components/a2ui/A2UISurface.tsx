import {
  AgentA2UISurface,
  type AgentA2UIActionEvent,
  type AgentA2UISurfaceProps,
} from '@auroraview/agent-ui/a2ui';

export type A2UISurfaceAction = AgentA2UIActionEvent;

/** Keep Desktop strings and the existing action envelope at the client boundary. */
export function A2UISurface({ onAction, ...props }: AgentA2UISurfaceProps) {
  return <AgentA2UISurface {...props}
    labels={{ invalid: '无法显示此工作面板', field: '输入', progress: '进度', image: '预览', action: '执行' }}
    onAction={onAction && (event => onAction({
      ...event,
      action: { name: event.action.name, context: { ...event.values, ...event.action.context } },
    }))} />;
}
