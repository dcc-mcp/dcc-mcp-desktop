import { memo, useMemo, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { AgentCommandCard, AgentToolCard, formatElapsedDuration, useActivityClock } from '@auroraview/agent-ui';
import { AgentActivityDots, AgentSourcesCard, AgentStreamingCard } from '@auroraview/agent-ui/streaming-cards';
import { AlertCircle, BookOpen, ShieldQuestion, TerminalSquare, Users, Wrench } from 'lucide-react';
import { PauseStreamGlyph } from '../ui/choiceIcons';
import { activityStatus, latestProgressSummary, publicActivityText, visibleActivitySteps } from '../../lib/chatActivity';
import { groupStatus, traceGroups, type TraceKind } from './activityTrace';
import type { PersonaState } from '../../vendor/conversation/Persona';
import type { ReasoningDisplayMode } from '../../types/ecosystem';
import type { ExecutionStep } from '../../types/workbench';
import { FoldedOutput, longOutput } from './FoldedOutput';
import { useOutputFold, type OutputChoices } from './TurnOutputScope';
import './activityTrace.css';

interface Props {
  thoughtDurationSec?: string;
  steps: ExecutionStep[];
  streaming: boolean;
  sessionId?: string;
  runKey?: string;
  activity?: PersonaState;
  interrupted?: boolean;
  pendingLabel?: string;
  /** Last public progress summary retained across tool promotions and quiet gaps. */
  lastProgressSummary?: string;
  displayMode?: ReasoningDisplayMode;
  requiresApproval?: boolean;
  onOpenWebLink?: (url: string, label?: string) => void;
}

/** A manual disclosure choice belongs to one run, even when the display mode changes. */
export const ActivityTraceDisclosure = memo(function ActivityTraceDisclosure(props: Props) {
  return <TurnActivity key={JSON.stringify([props.sessionId, props.runKey])} {...props} />;
});

const icons = { command: TerminalSquare, read: BookOpen, tool: Wrench, delegate: Users, progress: Wrench };
const units = { command: 'command', read: 'file read', tool: 'tool call', delegate: 'subagent assignment', progress: 'progress update' };

// Keep ticks inside this leaf so neither past groups nor the surrounding turn rerender.
const LiveActivity = memo(function LiveActivity({ label, origin }: { label?: string; origin: number }) {
  const { t } = useTranslation();
  const [offset] = useState(() => Math.max(0, Date.now() - origin));
  const elapsed = useActivityClock(true, undefined, offset);
  const seconds = Math.floor(elapsed / 1000);
  return (
    <div className="dcc-trace-live">
      <AgentActivityDots variant="compact" />
      {label && <span role="status">{label}</span>}
      <span data-activity-clock={true} role="timer" aria-live="off">
        {seconds < 60 ? t('chat.activity.elapsedSeconds', { seconds, defaultValue: `${seconds}s` })
          : formatElapsedDuration(elapsed)}
      </span>
    </div>
  );
});

type TraceCardProps = Omit<ComponentProps<typeof AgentStreamingCard>, 'expanded' | 'collapsible' | 'onExpandedChange'> & {
  defaultOpen: boolean;
  waiting: boolean;
  choices: OutputChoices;
  groupKey: string;
};

function TraceCard({ defaultOpen, waiting, choices, groupKey, ...card }: TraceCardProps) {
  const [expanded, setExpanded] = useOutputFold(defaultOpen, waiting, choices, groupKey);
  return <AgentStreamingCard {...card} collapsible={!waiting} expanded={expanded} onExpandedChange={setExpanded} />;
}

function TurnActivity({
  steps, streaming, activity = streaming ? 'thinking' : 'idle', interrupted,
  thoughtDurationSec, displayMode = 'minimal', requiresApproval = false, pendingLabel, lastProgressSummary, onOpenWebLink,
}: Props) {
  const { t } = useTranslation();
  // Preserve a manual choice when the entire trace is temporarily hidden.
  const [choices] = useState<OutputChoices>(() => new Map());
  const [origin] = useState(Date.now);
  const visible = useMemo(() => visibleActivitySteps(steps, displayMode), [steps, displayMode]);
  const status = activityStatus(activity, streaming, visible, interrupted);
  const active = status === 'running' || status === 'thinking' || status === 'streaming';
  const latestSummary = useMemo(
    () => (displayMode === 'steps_only' ? undefined : latestProgressSummary(visible)),
    [visible, displayMode],
  );
  const compactSummary = latestSummary?.replace(/\s+/g, ' ').trim();
  const labels = useMemo(() => ({
    tool: t('chat.activity.tool'), command: t('chat.activity.command'),
    read: t('chat.activity.fileRead', 'Read file'), delegate: t('chat.activity.delegate', 'Assign subagent'),
    progress: t('chat.activity.progress', 'Progress'),
  }), [t]);
  const hidden = displayMode === 'hidden';
  const inline = displayMode === 'expanded';
  const groups = useMemo(() => hidden ? [] : traceGroups(visible, active, labels, inline), [hidden, visible, active, labels, inline]);
  if (hidden || (!streaming && !groups.length && !compactSummary)) return null;

  const phaseLabel = pendingLabel && activity === 'thinking'
    ? t('chat.activity.awaitingReply', 'Waiting for a reply')
    : t(`personaStatus.${activity}`);
  let lastGroup = -1;
  let lastNote = -1;
  let liveGroup = -1;
  groups.forEach((group, index) => {
    if (group.kind === 'summary') lastNote = index;
    else {
      lastGroup = index;
      if (active && groupStatus(group.items) === 'running') liveGroup = index;
    }
  });

  const duration = Number(thoughtDurationSec);
  const expand = t('chat.activity.expand');
  const collapse = t('chat.activity.collapse');
  const paused = interrupted ? t('chat.activity.interruptedRun', 'Interrupted')
    : activity === 'waiting' ? t('personaStatus.waiting') : t('chat.activity.interrupted');
  const failed = t('personaStatus.failed');
  const completed = t('personaStatus.success');
  const running = t('sidebar.running');
  const cancelled = t('chat.activity.cancelled');
  const detailLabels = {
    pending: paused, running, completed, failed, cancelled,
    tool: labels.tool, command: labels.command, output: t('chat.activity.output'),
    noOutput: t('chat.activity.noOutput'), exitCode: t('chat.activity.exitCode'),
    showDetails: expand, hideDetails: collapse,
  };
  const outcomeNeeded = (status === 'error' || status === 'paused') && !groups.some(group =>
    group.kind !== 'summary' && groupStatus(group.items) === status && (status !== 'paused' || (!interrupted && activity !== 'waiting') ||
      group.items.some(item => item.status === 'pending')));
  const Outcome = status === 'error' ? AlertCircle : activity === 'waiting' ? ShieldQuestion : PauseStreamGlyph;
  const publicSummary = displayMode !== 'steps_only' && (compactSummary || (streaming && lastProgressSummary))
    ? publicActivityText(compactSummary || lastProgressSummary || '')
    : '';

  function summary(kind: TraceKind, count: number) {
    return t(`chat.activity.groups.${kind}`, {
      count, defaultValue: `${count} ${units[kind]}${count === 1 ? '' : 's'}`,
    });
  }

  return (
    <div data-testid="activity-trace-disclosure" data-display-mode={displayMode}
      data-streaming={active} data-status={status} className="dcc-activity-trace">
      {groups.map((group, index) => {
        if (group.kind === 'summary') {
          return <p key={group.key} className="dcc-trace-progress text-[12px] leading-relaxed text-[var(--dcc-secondary)]"
            data-testid={index === lastNote ? 'last-progress-summary' : undefined}>{group.text}</p>;
        }
        const { key, kind, items, sources } = group;
        const state = groupStatus(items);
        const Icon = icons[kind];
        const current = items.find(item => item.status === 'running');
        const name = kind === 'tool' && current?.kind === 'tool' && current.name !== labels.tool ? current.name : '';
        const latestProgress = kind === 'progress'
          ? [...items].reverse().find(item => item.kind === 'tool')?.name
          : undefined;
        const title = latestProgress || summary(kind, items.length);
        const waiting = items.some(item => item.status === 'pending' && !item.resultUnknown);
        const recorded = items.some(item => item.resultUnknown);
        const unknown = t('chat.activity.unconfirmed');
        const stopped = waiting ? paused : recorded ? unknown : cancelled;
        return (
          <div key={key} data-activity-kind={kind}>
            <TraceCard choices={choices} groupKey={key}
              title={name ? `${title} · ${name}` : title}
              icon={<Icon size={16} />} status={state} variant="borderless"
              headerActions={liveGroup === index ? <LiveActivity origin={origin} /> : undefined}
              elapsedMs={!streaming && index === lastGroup && duration > 0 ? duration * 1000 : undefined}
              defaultOpen={displayMode === 'expanded'} waiting={waiting && requiresApproval}
              labels={{ running: liveGroup === index ? phaseLabel : running, paused: stopped,
                done: completed, error: failed, expand, collapse }}
            >
              {items.map((item, position) => {
                const id = JSON.stringify([item.id, position]);
                if (item.resultUnknown) {
                  return <div key={id} className="dcc-trace-entry" data-status="recorded">
                    <span>{item.kind === 'command' ? item.command : item.name}</span><span>{unknown}</span>
                  </div>;
                }
                if (item.kind === 'command' && item.output) {
                  const lines = item.output.split('\n').length;
                  return (
                    <div key={id} data-status={item.status}>
                      <div className="dcc-trace-entry" data-status={item.status}>
                        <span>{item.command}</span>
                        <span>{detailLabels[item.status]}</span>
                        {item.exitCode !== undefined && <span>{detailLabels.exitCode} {item.exitCode}</span>}
                      </div>
                      {longOutput(item.output, lines)
                        ? <FoldedOutput label={detailLabels.output} text={item.output} lines={lines} />
                        : <pre className="dcc-command-output">{item.output}</pre>}
                    </div>
                  );
                }
                if (item.kind === 'command' && item.exitCode !== undefined) {
                  return <AgentCommandCard key={id} activity={item} labels={detailLabels} />;
                }
                if (item.kind === 'tool' && item.output) {
                  return <AgentToolCard key={id} activity={item}
                    labels={{ ...detailLabels, output: t('chat.activity.duration', 'Duration') }} />;
                }
                return (
                  <div key={id} className="dcc-trace-entry" data-status={item.status}>
                    <span>{item.kind === 'tool' ? item.name : item.command}</span>
                    <span>{detailLabels[item.status]}</span>
                  </div>
                );
              })}
              {sources.length > 0 && <AgentSourcesCard sources={sources} defaultExpanded
                labels={{ heading: t('chat.activity.sources'), showDetails: expand, hideDetails: collapse,
                  openSource: t('chat.activity.openSource') }}
                onOpenSource={onOpenWebLink && (source => onOpenWebLink(source.url!, source.title))} />}
            </TraceCard>
          </div>
        );
      })}
      {active && liveGroup < 0 && <LiveActivity origin={origin} label={phaseLabel} />}
      {outcomeNeeded && <div className="dcc-trace-outcome" role="status">
        <Outcome size={16} aria-hidden="true" />
        {status === 'error' ? failed : paused}
      </div>}
      {publicSummary && lastNote < 0 && (
        <p
          data-testid="last-progress-summary"
          className="mt-1 px-1 text-[12px] leading-relaxed text-[var(--dcc-secondary)] line-clamp-2"
        >
          {publicSummary}
        </p>
      )}
    </div>
  );
}
