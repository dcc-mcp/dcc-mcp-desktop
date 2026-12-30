import { useEffect, useMemo } from 'react';
import { isLiveCallActive, isLiveCallVisible } from '@dcc-mcp/live-call/types';
import { resolveCallShortcut } from '@dcc-mcp/live-call/shortcuts';
import { useOverlayOcclusion } from '../../lib/useOverlayOcclusion';
import { useLiveCallStore } from '../../stores/useLiveCallStore';
import { resolveAgentDisplayName, useWorkbenchStore } from '../../stores/useWorkbenchStore';
import { bindLiveChatModels, liveCallControls } from './liveCallControls';
import { LiveCallBar, LiveCallSummaryCard } from './LiveCallBar';

function shortDirName(raw?: string | null): string {
  if (!raw) return '';
  const cleaned = raw.trim().replace(/^\\\\\?\\/, '').replace(/[\\/]+$/, '');
  const parts = cleaned.split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || cleaned;
}

/**
 * Keeps an active voice call alive, controllable, and environment-aware across
 * every view, thread, project directory, and DCC context in the desktop shell.
 */
export function GlobalLiveCallHost({ embedded = false }: { embedded?: boolean }) {
  const workbench = useWorkbenchStore();
  const call = useLiveCallStore();
  useEffect(bindLiveChatModels, []);
  const {
    railView,
    workspaceMode,
    threads,
    activeThreadId,
    draftProjectDir,
    instances,
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
    pendingApprovalsBySession,
    setRailView,
    selectThread,
    openBrowserTab,
  } = workbench;

  const {
    phase,
    interruptStatus,
    interruptTurn,
    playback,
    playbackReady,
    skipPlayback,
    activeSessionId,
    activeDccTarget,
    activeEnvironmentLabel,
    muted,
    speakerMuted,
    expanded,
    provider,
    voiceModel,
    heard,
    caption,
    progressLabel,
    transcriptTurns,
    lastHangupSummary,
    audioStream,
    ringbackStyle,
    elapsedSec,
    syncEnvironmentContext,
    toggleMute,
    toggleSpeakerMute,
    toggleExpanded,
    cycleRingtone,
    hangUp,
    dismissHangupSummary,
  } = call;

  const activeThread = useMemo(
    () => threads.find((th) => th.id === activeThreadId) ?? null,
    [threads, activeThreadId],
  );
  const projectDir = activeThread?.projectDir || draftProjectDir || '';
  const onlineDcc = useMemo(
    () => activeDccTarget
      ? instances.find((inst) => inst.online && inst.id === activeDccTarget.instanceId
        && (inst.hostPid ?? inst.pid) === activeDccTarget.pid) ?? null
      : null,
    [instances, activeDccTarget],
  );

  const computedEnvLabel = useMemo(() => {
    const parts: string[] = [];
    if (activeThread?.title) parts.push(activeThread.title);
    const dirName = shortDirName(projectDir);
    if (dirName) parts.push(dirName);
    if (onlineDcc?.dccApp) parts.push(onlineDcc.dccApp);
    if (railView !== 'home') parts.push(railView);
    return parts.join(' · ') || workspaceMode;
  }, [activeThread?.title, projectDir, onlineDcc?.dccApp, railView, workspaceMode]);

  const callReady = phase === 'live' || phase === 'thinking';
  useOverlayOcclusion(!embedded && railView !== 'home' && isLiveCallActive(phase) && (speakerMuted || expanded));
  // Continuously sync environment switches (thread / project / DCC / view) to the active call
  // without dropping WebRTC audio or requiring a hang-up.
  useEffect(() => {
    if (!callReady) return;
    void syncEnvironmentContext({
      sessionId: activeThread?.cuemeshSessionId ?? null,
      environmentLabel: computedEnvLabel,
      projectDir: projectDir || null,
      dccApp: onlineDcc?.dccApp ?? null,
      railView,
      context: `Workspace: ${workspaceMode}; View: ${railView}${projectDir ? `; Project: ${projectDir}` : ''}${onlineDcc ? `; DCC: ${onlineDcc.dccApp}` : ''}`,
    });
  }, [
    callReady,
    activeThread?.cuemeshSessionId,
    computedEnvLabel,
    projectDir,
    onlineDcc,
    railView,
    workspaceMode,
    syncEnvironmentContext,
  ]);

  // Global call shortcuts (Ctrl/Cmd+Shift+M mute, Ctrl/Cmd+Shift+H hang up) stay active
  // even when the user navigates away from the chat view (Feed / Memory / Plugins / Settings).
  useEffect(() => {
    if (embedded || !isLiveCallActive(phase) || railView === 'home') return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      const action = resolveCallShortcut(event);
      if (!action) return;
      event.preventDefault();
      if (action === 'mute') toggleMute();
      else void hangUp();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [embedded, phase, railView, toggleMute, hangUp]);

  // When on the chat view (`railView === 'home'`), HybridComposer renders the inline LiveCallBar.
  // On every other view, keep a persistent floating call dock visible so users can freely
  // switch environments during a call without losing controls or transcript.
  if (embedded || railView === 'home' || !isLiveCallVisible(phase)) {
    if (embedded || railView === 'home' || !lastHangupSummary) return null;
    return (
      <div data-testid="global-live-call-summary" className="pointer-events-none fixed bottom-4 left-1/2 z-40 w-[min(760px,calc(100vw-32px))] -translate-x-1/2">
        <div className="pointer-events-auto"><LiveCallSummaryCard summary={lastHangupSummary} onDismiss={dismissHangupSummary} /></div>
      </div>
    );
  }

  const agentDisplayName = resolveAgentDisplayName({
    runtimeConfig,
    personalMemory,
    cuemeshAgents,
    leadAgentId,
  });
  const targetSession = activeSessionId || activeThread?.cuemeshSessionId || '';
  const pendingApprovalCount = targetSession
    ? (pendingApprovalsBySession[targetSession]?.length ?? 0)
    : 0;

  return (
    <div
      data-testid="global-live-call-dock"
      className="pointer-events-none fixed bottom-4 left-1/2 z-40 w-[min(760px,calc(100vw-32px))] -translate-x-1/2"
    >
      <div className="pointer-events-auto">
        <LiveCallBar
          floating
          phase={phase}
          interruptStatus={interruptStatus}
          onInterrupt={interruptTurn}
          playback={playbackReady ? playback : undefined}
          onSkipPlayback={skipPlayback}
          muted={muted}
          speakerMuted={speakerMuted}
          expanded={expanded}
          provider={provider}
          voiceModelLabel={voiceModel}
          voiceModelVerified={call.voiceModelVerified}
          {...liveCallControls(workbench, call).props}
          environmentLabel={activeEnvironmentLabel ?? undefined}
          pendingApprovalCount={pendingApprovalCount}
          onFocusApprovals={() => {
            setRailView('home');
            if (targetSession && activeThread?.cuemeshSessionId !== targetSession) {
              void selectThread(targetSession);
            }
          }}
          onReturnToChat={() => {
            setRailView('home');
            if (targetSession && activeThread?.cuemeshSessionId !== targetSession) {
              void selectThread(targetSession);
            }
          }}
          agentName={agentDisplayName}
          heard={heard}
          caption={caption}
          progressLabel={progressLabel}
          transcriptTurns={transcriptTurns}
          ringbackStyle={ringbackStyle}
          audioStream={audioStream}
          elapsedSec={elapsedSec}
          onToggleMute={toggleMute}
          onToggleSpeakerMute={toggleSpeakerMute}
          onToggleExpanded={toggleExpanded}
          onCycleRingtone={cycleRingtone}
          onHangUp={() => void hangUp()}
          onOpenWebLink={(url, label) => openBrowserTab(url, label)}
        />
      </div>
    </div>
  );
}
