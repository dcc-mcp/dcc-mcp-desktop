import { memo, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentActivityList } from '@auroraview/agent-ui';
import { AgentSourcesCard, AgentStreamingCard } from '@auroraview/agent-ui/streaming-cards';
import { AlertCircle, Check, FilePenLine, MessageSquareText, Pause, Search, ShieldQuestion, Sparkles, TerminalSquare } from 'lucide-react';
import {
  activitySources, activityStatus, publicActivities, visibleActivitySteps,
} from '../../lib/chatActivity';
import type { PersonaState } from '../../vendor/conversation/Persona';
import type { ReasoningDisplayMode } from '../../types/ecosystem';
import type { ExecutionStep } from '../../types/workbench';

interface Props {
  thoughtDurationSec?: string;
  steps: ExecutionStep[];
  streaming: boolean;
  sessionId?: string;
  runKey?: string;
  activity?: PersonaState;
  interrupted?: boolean;
  pendingLabel?: string;
  displayMode?: ReasoningDisplayMode;
  onOpenWebLink?: (url: string, label?: string) => void;
}

/** A manual disclosure choice belongs to one run, even when the display mode changes. */
export const ActivityTraceDisclosure = memo(function ActivityTraceDisclosure(props: Props) {
  return <TurnActivity key={JSON.stringify([props.sessionId, props.runKey])} {...props} />;
});

function TurnActivity({
  steps, streaming, activity = streaming ? 'thinking' : 'idle', interrupted,
  thoughtDurationSec, runKey, displayMode = 'minimal', pendingLabel, onOpenWebLink,
}: Props) {
  const { t } = useTranslation();
  const [manualExpanded, setManualExpanded] = useState<boolean>();
  const visible = useMemo(() => visibleActivitySteps(steps), [steps]);
  const status = activityStatus(activity, streaming, visible, interrupted);
  const active = status === 'running' || status === 'thinking' || status === 'streaming';
  const activities = useMemo(() => publicActivities(visible, active), [visible, active]);
  const sources = useMemo(() => activitySources(visible), [visible]);
  if (displayMode === 'hidden' || (!streaming && !visible.length)) return null;

  const current = activities.find(item => item.status === 'running');
  const completed = activities.filter(item => item.status === 'completed').length;
  const title = pendingLabel || (current?.kind === 'tool' ? current.name
    : current?.kind === 'command' ? current.command : visible.length
      ? t('chat.stepsHeader', { count: visible.length }) : t('chat.activity.title'));
  const Icon = status === 'error' ? AlertCircle : status === 'done' ? Check
    : status === 'paused' ? (activity === 'waiting' ? ShieldQuestion : Pause)
    : activity === 'searching' ? Search : status === 'thinking' ? Sparkles
    : status === 'streaming' ? MessageSquareText
    : visible.some(step => step.status === 'running' && step.file) ? FilePenLine : TerminalSquare;
  const duration = Number(thoughtDurationSec);
  const expand = t('chat.activity.expand');
  const collapse = t('chat.activity.collapse');
  const paused = activity === 'waiting' ? t('personaStatus.waiting') : t('chat.activity.interrupted');

  return <div data-testid="activity-trace-disclosure" data-streaming={active} className="min-w-0">
    <AgentStreamingCard title={title}
      icon={<Icon size={14} />} status={status} variant="borderless"
      badge={active && visible.length ? `${completed}/${visible.length}` : undefined}
      liveClock={active} clockKey={runKey} elapsedMs={!active && duration > 0 ? duration * 1000 : undefined}
      collapsible={visible.length > 0} expanded={manualExpanded ?? (displayMode === 'expanded')}
      onExpandedChange={setManualExpanded}
      labels={{
        thinking: t('personaStatus.thinking'), streaming: t('personaStatus.speaking'),
        running: t(`personaStatus.${activity}`), paused, done: t('personaStatus.success'),
        error: t('personaStatus.failed'), expand, collapse,
      }}>
      {activities.length > 0 && <AgentActivityList activities={activities} labels={{
        activity: t('chat.activity.title'), tool: t('chat.activity.tool'), command: t('chat.activity.command'),
        pending: paused, running: t('sidebar.running'), completed: t('personaStatus.success'),
        failed: t('personaStatus.failed'), cancelled: t('chat.activity.cancelled'),
        output: t('chat.activity.output'), noOutput: t('chat.activity.noOutput'), exitCode: t('chat.activity.exitCode'),
        showDetails: expand, hideDetails: collapse,
      }} />}
      {sources.length > 0 && <AgentSourcesCard sources={sources} defaultExpanded
        labels={{ heading: t('chat.activity.sources'), showDetails: expand, hideDetails: collapse,
          openSource: t('chat.activity.openSource') }}
        onOpenSource={onOpenWebLink && (source => onOpenWebLink(source.url!, source.title))} />}
    </AgentStreamingCard>
  </div>;
}
