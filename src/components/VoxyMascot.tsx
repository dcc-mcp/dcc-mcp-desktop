import {
  resolveAgentPresencePhase,
  type AgentPresencePhase,
} from '@auroraview/agent-ui';
import i18n from '../i18n';
import { AssistantAvatar } from './AssistantAvatar';
import type { AssistantAppearance } from '../types/workbench';
import type { PersonaState } from '../vendor/conversation/Persona';

const presence: Record<PersonaState, AgentPresencePhase> = {
  idle: 'idle',
  thinking: 'thinking',
  searching: 'executing',
  executing: 'executing',
  waiting: 'attention',
  failed: 'error',
  success: 'done',
  speaking: 'streaming',
  mcp: 'executing',
  cua: 'executing',
};

export function resolveMuseMicroStatus(state: PersonaState, lanes = 0) {
  if (state === 'idle' && !lanes) return null;
  return {
    label: state === 'idle'
      ? i18n.t('personaStatus.background', { count: lanes })
      : i18n.t(`personaStatus.${state}`),
    phase: resolveAgentPresencePhase({ activePhase: state === 'idle' ? 'thinking' : presence[state] }),
  };
}

export { AssistantAvatar as VoxyAvatar };

export function VoxyDeskScene({
  appearance,
  animate = true,
  activeKeyIndex = null,
  leftPawHit = false,
  rightPawHit = false,
  mousePressed = false,
}: {
  appearance: AssistantAppearance;
  animate?: boolean;
  activeKeyIndex?: number | null;
  leftPawHit?: boolean;
  rightPawHit?: boolean;
  mousePressed?: boolean;
}) {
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
    <div className="relative h-full w-full select-none">
      <div className="absolute inset-x-0 bottom-[32%] flex justify-center">
        <AssistantAvatar {...appearance} size={82} animate={animate} />
      </div>
      <svg viewBox="0 0 236 134" className="relative h-full w-full overflow-visible" aria-hidden="true">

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
    </div>
  );
}
