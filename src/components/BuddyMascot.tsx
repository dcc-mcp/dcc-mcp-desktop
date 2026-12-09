import {
  resolveAgentPresencePhase,
  type AgentPresencePhase,
} from '@auroraview/agent-ui';
import i18n from '../i18n';
import type {
  ActivePersonalLane,
  BuddySkin,
  ChatTurn,
  OraPhase,
  UiLocale,
} from '../types/workbench';

export interface MuseMicroStatus {
  label: string;
  tone: 'thinking' | 'acting' | 'replying' | 'background';
}

/**
 * Derive a subtle, calm micro-status phrase from live turn/tool activity.
 * Returns `null` when DCC Buddy is idle so the header stays quiet and distraction-free.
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
      if (/memory|remember|recall|soul|identity|instruction/.test(low)) {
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

export function getAppearanceName(skin: BuddySkin, lng?: UiLocale): string {
  return i18n.t(`appearances.${skin}`, { lng: lng || i18n.language });
}

export function BuddyAvatar({
  skin,
  size = 24,
  animated = true,
  active = false,
  className = '',
}: {
  skin: BuddySkin;
  size?: number;
  animated?: boolean;
  active?: boolean;
  className?: string;
}) {
  const motionCls = !animated ? '' : active ? 'dcc-buddy-bob-fast' : 'dcc-buddy-bob';
  if (skin === 'classic') {
    return (
      <svg
        width={size}
        height={size}
        viewBox="-1.3 -1.38 2.6 2.75"
        className={className}
        aria-hidden="true"
      >
        {animated && (
          <ellipse
            cx="0"
            cy="1.15"
            rx="0.72"
            ry="0.13"
            fill="currentColor"
            className="dcc-buddy-shadow opacity-20"
          />
        )}
        <g className={motionCls}>
          <rect x="-0.95" y="-0.72" width="1.76" height="1.74" rx="0.46" fill="#0E84EE" />
          <rect x="-0.82" y="-0.86" width="1.76" height="1.74" rx="0.46" fill="#16B9E6" />
          <path
            d="M-0.4-0.9L-0.17-0.74L0-1.12L0.17-0.74L0.4-0.9L0.31-0.63L-0.31-0.63Z"
            fill="#FACC15"
            className={animated ? 'dcc-buddy-ears' : ''}
          />
          <g className={animated ? 'dcc-buddy-eyes' : ''}>
            <rect x="-0.45" y="-0.21" width="0.31" height="0.45" rx="0.13" fill="#E9F6FB" />
            <rect x="0.16" y="-0.21" width="0.31" height="0.45" rx="0.13" fill="#E9F6FB" />
            <g className={animated ? 'dcc-buddy-pupils' : ''}>
              <rect x="-0.34" y="-0.09" width="0.17" height="0.25" rx="0.08" fill="#0B1F45" />
              <rect x="0.22" y="-0.09" width="0.17" height="0.25" rx="0.08" fill="#0B1F45" />
              <circle cx="-0.29" cy="-0.03" r="0.05" fill="#FFF" />
              <circle cx="0.27" cy="-0.03" r="0.05" fill="#FFF" />
            </g>
          </g>
          <ellipse cx="-0.56" cy="0.28" rx="0.12" ry="0.065" fill="#7DD3FC" opacity="0.7" />
          <ellipse cx="0.58" cy="0.28" rx="0.12" ry="0.065" fill="#7DD3FC" opacity="0.7" />
          <circle
            cx="-0.52"
            cy="0.93"
            r="0.19"
            fill="#E0F2FE"
            stroke="#0E84EE"
            strokeWidth="0.07"
          />
          <circle
            cx="0.54"
            cy="0.93"
            r="0.19"
            fill="#E0F2FE"
            stroke="#0E84EE"
            strokeWidth="0.07"
          />
        </g>
      </svg>
    );
  }

  return (
    <svg
      width={size}
      height={size}
      viewBox="-1.3 -1.32 2.6 2.68"
      className={className}
      aria-hidden="true"
    >
      {animated && (
        <ellipse
          cx="0"
          cy="1.13"
          rx="0.74"
          ry="0.13"
          fill="currentColor"
          className="dcc-buddy-shadow opacity-20"
        />
      )}
      <g className={motionCls}>
        <path
          d="M-0.90-0.06C-0.84-0.60-0.49-0.94-0.03-0.96C0.48-0.99 0.83-0.62 0.91-0.11C1.03 0.08 1.05 0.33 0.92 0.54C0.74 0.85 0.37 0.95 0 0.95C-0.43 0.97-0.82 0.82-0.94 0.54C-1.06 0.33-1.02 0.08-0.90-0.06Z"
          fill="#FFF6E5"
          stroke="#392735"
          strokeWidth="0.085"
        />
        <ellipse cx="-0.44" cy="0.31" rx="0.14" ry="0.075" fill="#EFAEAA" />
        <ellipse cx="0.44" cy="0.31" rx="0.14" ry="0.075" fill="#EFAEAA" />
        <g className={animated ? 'dcc-buddy-eyes' : ''}>
          <g className={animated ? 'dcc-buddy-pupils' : ''}>
            <ellipse cx="-0.29" cy="0.11" rx="0.125" ry="0.18" fill="#392735" />
            <ellipse cx="0.29" cy="0.11" rx="0.125" ry="0.18" fill="#392735" />
            <circle cx="-0.25" cy="0.04" r="0.045" fill="#FFF" />
            <circle cx="0.33" cy="0.04" r="0.045" fill="#FFF" />
          </g>
        </g>
        <path
          d="M-0.11 0.31 Q-0.01 0.39 0.09 0.31"
          stroke="#392735"
          strokeWidth="0.06"
          fill="none"
          strokeLinecap="round"
        />
        <g className={animated ? 'dcc-buddy-ears' : ''}>
          <path
            d="M0.34-0.65L0.68-0.92L0.84-0.73L0.51-0.48Z"
            fill="#62C6D2"
            stroke="#392735"
            strokeWidth="0.06"
          />
          <rect
            x="0.47"
            y="-0.69"
            width="0.115"
            height="0.115"
            fill="#E9AD55"
            stroke="#392735"
            strokeWidth="0.03"
          />
        </g>
        <circle
          cx="-0.48"
          cy="0.93"
          r="0.19"
          fill="#FFFEF8"
          stroke="#392735"
          strokeWidth="0.07"
        />
        <circle
          cx="0.48"
          cy="0.93"
          r="0.19"
          fill="#FFFEF8"
          stroke="#392735"
          strokeWidth="0.07"
        />
      </g>
    </svg>
  );
}

export function BuddyPerchedHero({
  skin,
  active = false,
}: {
  skin: BuddySkin;
  active?: boolean;
}) {
  return (
    <svg
      width={68}
      height={62}
      viewBox="-1.45 -1.35 2.9 2.6"
      className={active ? 'dcc-buddy-bob-fast' : 'dcc-buddy-bob'}
      aria-hidden="true"
    >
      {skin === 'classic' ? (
        <>
          <rect x="-0.96" y="-0.70" width="1.76" height="1.72" rx="0.44" fill="#0E84EE" />
          <rect x="-0.82" y="-0.84" width="1.76" height="1.72" rx="0.44" fill="#16B9E6" />
          <path
            d="M-0.40-0.88L-0.17-0.72L0-1.08L0.17-0.72L0.40-0.88L0.32-0.60L-0.32-0.60Z"
            fill="#FACC15"
            stroke="#FEF3C7"
            strokeWidth="0.05"
          />
          <rect x="-0.45" y="-0.18" width="0.31" height="0.45" rx="0.13" fill="#E9F6FB" />
          <rect x="0.17" y="-0.18" width="0.31" height="0.45" rx="0.13" fill="#E9F6FB" />
          <rect x="-0.34" y="-0.06" width="0.17" height="0.25" rx="0.07" fill="#0B1F45" />
          <rect x="0.23" y="-0.06" width="0.17" height="0.25" rx="0.07" fill="#0B1F45" />
          <circle cx="-0.29" cy="-0.01" r="0.05" fill="#FFF" />
          <circle cx="0.28" cy="-0.01" r="0.05" fill="#FFF" />
        </>
      ) : (
        <>
          <path
            d="M-0.90-0.06C-0.84-0.60-0.50-0.92-0.04-0.94C0.48-0.98 0.82-0.62 0.90-0.12C1.02 0.06 1.05 0.32 0.93 0.54C0.74 0.84 0.38 0.94-0.02 0.94C-0.44 0.96-0.82 0.82-0.95 0.54C-1.07 0.32-1.02 0.06-0.90-0.06Z"
            fill="#FFF6E5"
            stroke="#392735"
            strokeWidth="0.08"
          />
          <ellipse cx="-0.43" cy="0.30" rx="0.14" ry="0.075" fill="#EFAEAA" />
          <ellipse cx="0.43" cy="0.30" rx="0.14" ry="0.075" fill="#EFAEAA" />
          <ellipse cx="-0.29" cy="0.11" rx="0.125" ry="0.175" fill="#392735" />
          <ellipse cx="0.29" cy="0.11" rx="0.125" ry="0.175" fill="#392735" />
          <circle cx="-0.25" cy="0.04" r="0.042" fill="#FFF" />
          <circle cx="0.33" cy="0.04" r="0.042" fill="#FFF" />
          <path
            d="M-0.13 0.30 Q-0.03 0.39 0.08 0.30"
            stroke="#392735"
            strokeWidth="0.06"
            fill="none"
            strokeLinecap="round"
          />
          <path
            d="M0.34-0.64L0.66-0.90L0.82-0.72L0.50-0.48Z"
            fill="#62C6D2"
            stroke="#392735"
            strokeWidth="0.055"
          />
          <rect
            x="0.46"
            y="-0.68"
            width="0.11"
            height="0.11"
            fill="#E9AD55"
            stroke="#392735"
            strokeWidth="0.03"
          />
        </>
      )}
      <circle cx="-0.46" cy="0.92" r="0.21" fill="#FFFEF8" stroke="#392735" strokeWidth="0.07" />
      <circle cx="0.46" cy="0.92" r="0.21" fill="#FFFEF8" stroke="#392735" strokeWidth="0.07" />
    </svg>
  );
}

export function BuddyDeskScene({
  skin,
  phase = 'idle',
  activeKeyIndex = null,
  leftPawHit = false,
  rightPawHit = false,
  mousePressed = false,
}: {
  skin: BuddySkin;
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
      <g className={isRapid ? 'dcc-buddy-bob-fast' : 'dcc-buddy-bob'}>
        <svg x="79" y="13" width="78" height="78" viewBox="0 0 78 78" overflow="visible">
          <BuddyAvatar skin={skin} size={78} />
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

      {/* Detached left & right paws */}
      <g className={isRapid ? 'dcc-paw-loop' : leftPawHit ? 'dcc-paw-hit' : ''}>
        <circle
          cx={mousePressed ? 42 : 88}
          cy={mousePressed ? 92 : 85}
          r="10"
          fill="#FFFEF8"
          stroke="#392735"
          strokeWidth="1.6"
        />
      </g>
      <g className={isRapid ? 'dcc-paw-loop-alt' : rightPawHit ? 'dcc-paw-hit' : ''}>
        <circle cx="152" cy="85" r="10" fill="#FFFEF8" stroke="#392735" strokeWidth="1.6" />
      </g>
    </svg>
  );
}
