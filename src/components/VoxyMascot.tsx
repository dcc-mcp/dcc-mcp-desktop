import {
  resolveAgentPresencePhase,
  type AgentPresencePhase,
} from '@auroraview/agent-ui';
import i18n from '../i18n';
import type {
  ActivePersonalLane,
  ChatTurn,
  OraPhase,
  UiLocale,
  VoxySkin,
} from '../types/workbench';

export interface MuseMicroStatus {
  label: string;
  tone: 'thinking' | 'acting' | 'replying' | 'background';
}

/**
 * Derive a subtle, calm Muse-inspired micro-status phrase from live turn/tool activity.
 * Returns `null` when Voxy is serenely idle so the header stays quiet and distraction-free.
 */
export function resolveMuseMicroStatus(params: {
  running?: boolean;
  oraPhase?: OraPhase;
  latestTurn?: ChatTurn | null;
  activeLanes?: ActivePersonalLane[];
}): MuseMicroStatus | null {
  const { running = false, oraPhase = 'idle', latestTurn = null, activeLanes = [] } = params;
  const activeTurn = latestTurn?.streaming ? latestTurn : null;

  if (activeTurn) {
    const runningStep = [...(activeTurn.steps ?? [])]
      .reverse()
      .find((st) => st.status === 'running');
    if (runningStep?.text) {
      const low = runningStep.text.toLowerCase();
      if (/memory|remember|recall|soul|identity/.test(low)) {
        return { label: '整理记忆中…', tone: 'acting' };
      }
      if (/maya|blender|houdini|unreal|3dsmax|krita|scene|dcc/.test(low)) {
        return { label: '巡检场景中…', tone: 'acting' };
      }
      if (/browser|web|http|fetch|search|cua/.test(low)) {
        return { label: '检索信息中…', tone: 'acting' };
      }
      if (/read|grep|glob|file|edit|write/.test(low)) {
        return { label: '读取上下文…', tone: 'acting' };
      }
      return { label: '执行操作中…', tone: 'acting' };
    }
    if (activeTurn.replyMarkdown && activeTurn.replyMarkdown.trim().length > 0) {
      return { label: '生成回复中…', tone: 'replying' };
    }
    return { label: '思考中…', tone: 'thinking' };
  }

  if (running || oraPhase === 'reason' || oraPhase === 'observe') {
    return { label: '思考中…', tone: 'thinking' };
  }
  if (oraPhase === 'act') {
    return { label: '执行操作中…', tone: 'acting' };
  }
  if (oraPhase === 'verify') {
    return { label: '校验结果中…', tone: 'acting' };
  }
  if (activeLanes.length > 0) {
    return {
      label: activeLanes.length > 1 ? `并行处理 (${activeLanes.length})…` : '后台处理中…',
      tone: 'background',
    };
  }
  return null;
}

/**
 * Bridge `MuseMicroStatus` onto `@auroraview/agent-ui`'s shared `AgentPresencePhase`
 * so Desktop, docked DCC panels, and Web surfaces render identical calm presence pills.
 */
export function resolveMusePresencePhase(status: MuseMicroStatus | null): AgentPresencePhase {
  if (!status) {
    return resolveAgentPresencePhase({});
  }
  if (status.tone === 'replying') {
    return resolveAgentPresencePhase({ streaming: true });
  }
  if (status.tone === 'acting') {
    const activePhase: AgentPresencePhase = /记忆/.test(status.label) ? 'memory' : 'executing';
    return resolveAgentPresencePhase({ running: true, activePhase });
  }
  return resolveAgentPresencePhase({ running: true });
}

export function getPersonaName(skin: VoxySkin, lng?: UiLocale): string {
  return i18n.t(`personas.${skin}`, { lng: lng || i18n.language });
}

type Pose = 'idle' | 'look' | 'work' | 'happy' | 'warn';

export function VoxyAvatar({
  skin, size = 24, animated = true, active = false,
  pose = active ? 'work' : 'idle', className = '',
}: {
  skin: VoxySkin;
  size?: number;
  animated?: boolean;
  active?: boolean;
  pose?: Pose;
  className?: string;
}) {
  const motion = !animated ? '' : active ? 'dcc-voxy-bob-fast' : 'dcc-voxy-bob';
  return (
    <svg width={size} height={size} viewBox="0 0 128 128" className={className} aria-hidden="true">
      <image className={motion} href={'/branding/voxy/' + skin + '/' + pose + '.svg'} width="128" height="128" />
    </svg>
  );
}

export function VoxyPerchedHero({ skin, active = false }: { skin: VoxySkin; active?: boolean }) {
  return <VoxyAvatar skin={skin} size={62} active={active} />;
}

export function VoxyDeskScene({
  skin,
  phase = 'idle',
  activeKeyIndex = null,
  leftPawHit = false,
  rightPawHit = false,
  mousePressed = false,
}: {
  skin: VoxySkin;
  phase?: OraPhase;
  activeKeyIndex?: number | null;
  leftPawHit?: boolean;
  rightPawHit?: boolean;
  mousePressed?: boolean;
}) {
  const isRapid = phase === 'act' || phase === 'reason';
  const keys: Array<{ idx: number; x: number; y: number }> = [];
  for (let row = 0; row < 3; row += 1) {
    for (let col = 0; col < 9; col += 1) {
      keys.push({
        idx: row * 9 + col,
        x: 76 + col * 13,
        y: 98 + row * 7,
      });
    }
  }

  return (
    <svg viewBox="0 0 236 134" className="h-full w-full overflow-visible select-none">
      <g className={isRapid ? 'dcc-voxy-bob-fast' : 'dcc-voxy-bob'}>
        <svg x="79" y="13" width="78" height="78" viewBox="0 0 78 78" overflow="visible">
          <VoxyAvatar
            skin={skin}
            size={78}
            animated={false}
            pose={phase === 'act' ? 'work' : phase === 'idle' ? 'idle' : 'look'}
          />
        </svg>
      </g>

      {/* Operator-facing angled studio desk */}
      <path
        d="M10 90 L226 90 L236 130 L0 130 Z"
        fill="var(--dcc-desk-table)"
        stroke="var(--dcc-border-strong)"
        strokeWidth="1.2"
      />

      {/* Mouse pad + mouse */}
      <rect
        x="26"
        y="96"
        width="26"
        height="18"
        rx="8"
        fill={mousePressed ? '#3b82f6' : 'var(--dcc-canvas)'}
        stroke="var(--dcc-border-strong)"
        strokeWidth="1.2"
      />
      <line
        x1="39"
        y1="97"
        x2="39"
        y2="104"
        stroke="var(--dcc-border-strong)"
        strokeWidth="1"
      />

      {/* Mechanical compact keyboard */}
      <rect
        x="68"
        y="93"
        width="132"
        height="29"
        rx="6"
        fill="var(--dcc-canvas)"
        stroke="var(--dcc-border-strong)"
        strokeWidth="1.2"
      />
      {keys.map((k) => {
        const lit = activeKeyIndex === k.idx;
        return (
          <rect
            key={k.idx}
            x={k.x}
            y={k.y}
            width="10.5"
            height="5"
            rx="1.5"
            fill={lit ? '#3b82f6' : 'var(--dcc-active)'}
          />
        );
      })}

      {/* Key feedback stays on the desk. Each sprite already has a pair of hands. */}
      {(leftPawHit || rightPawHit) && (
        <rect x={mousePressed ? 26 : 68} y={mousePressed ? 96 : 93}
          width={mousePressed ? 26 : 132} height={mousePressed ? 18 : 29}
          rx="6" fill="none" stroke="var(--dcc-text)" strokeWidth="1.5" />
      )}
    </svg>
  );
}
