import { useState } from 'react';
import { LiveCallBar, type LiveCallBarProps } from '../../src/windows/main/LiveCallBar';

/** Synthetic display values for the production bar. No service, microphone or workbench required. */
export const liveCallBarProps = {
  phase: 'thinking',
  interruptStatus: 'ready',
  agentName: 'DCC Buddy',
  muted: false,
  speakerMuted: false,
  expanded: false,
  provider: null,
  heard: '',
  caption: '',
  progressLabel: 'Checking scene materials',
  transcriptTurns: [],
  ringbackStyle: 'off',
  audioStream: null,
  elapsedSec: 42,
} satisfies Partial<LiveCallBarProps>;

type Outcome = Exclude<LiveCallBarProps['interruptStatus'], 'ready' | 'pending'>;

/** Mount inside the Desktop theme and i18n provider. Remount to reset the scenario. */
export function LiveCallBarFixture({ floating = false, outcome = 'stopped' }: {
  floating?: boolean;
  outcome?: Outcome;
}) {
  const [phase, setPhase] = useState<LiveCallBarProps['phase']>(liveCallBarProps.phase);
  const [status, setStatus] = useState<LiveCallBarProps['interruptStatus']>('ready');
  const [muted, setMuted] = useState(false);
  const [speakerMuted, setSpeakerMuted] = useState(false);
  const [expanded, setExpanded] = useState(false);
  return (
    <LiveCallBar
      {...liveCallBarProps}
      floating={floating}
      phase={phase}
      muted={muted}
      speakerMuted={speakerMuted}
      expanded={expanded}
      interruptStatus={status}
      onInterrupt={async () => {
        setStatus('pending');
        await new Promise((resolve) => setTimeout(resolve, 800));
        setStatus(outcome);
        if (outcome === 'stopped' || outcome === 'empty') {
          setPhase((current) => current === 'ended' ? current : 'live');
        }
      }}
      onToggleMute={() => setMuted((value) => !value)}
      onToggleSpeakerMute={() => setSpeakerMuted((value) => !value)}
      onToggleExpanded={() => setExpanded((value) => !value)}
      onCycleRingtone={() => undefined}
      onHangUp={() => setPhase('ended')}
    />
  );
}
