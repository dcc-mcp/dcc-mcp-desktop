import { resolveBotEmblemStyle, type BotGeometricShape } from '../config/workspaceModes';

export function BotGeometricAvatar({
  agentId = 'bot',
  name,
  index = 0,
  size = 24,
  shape,
  accent,
  shapeOverride,
  active = false,
  running = false,
  className = '',
}: {
  agentId?: string;
  name?: string;
  index?: number;
  size?: number;
  shape?: BotGeometricShape;
  accent?: string;
  shapeOverride?: BotGeometricShape;
  active?: boolean;
  running?: boolean;
  className?: string;
}) {
  const style = resolveBotEmblemStyle(agentId, index);
  const resolvedShape = shapeOverride ?? shape ?? style.shape;
  const resolvedAccent = accent ?? style.accent;
  const monogram = (name || agentId).trim().slice(0, 1).toUpperCase() || 'B';
  const strokeW = active ? '1.9' : '1.5';

  return (
    <span
      className={`relative inline-grid shrink-0 place-items-center ${className}`}
      style={{ width: size, height: size }}
      aria-hidden="true"
    >
      <svg width={size} height={size} viewBox="0 0 24 24" className="overflow-visible">
        {resolvedShape === 'circle' && (
          <circle
            cx="12"
            cy="12"
            r="10"
            fill="var(--dcc-card)"
            stroke={resolvedAccent}
            strokeWidth={strokeW}
          />
        )}
        {resolvedShape === 'hexagon' && (
          <polygon
            points="12,2 20.6,7 20.6,17 12,22 3.4,17 3.4,7"
            fill="var(--dcc-card)"
            stroke={resolvedAccent}
            strokeWidth={strokeW}
            strokeLinejoin="round"
          />
        )}
        {resolvedShape === 'diamond' && (
          <polygon
            points="12,2 22,12 12,22 2,12"
            fill="var(--dcc-card)"
            stroke={resolvedAccent}
            strokeWidth={strokeW}
            strokeLinejoin="round"
          />
        )}
        {resolvedShape === 'triangle' && (
          <polygon
            points="12,3 21.5,19.5 2.5,19.5"
            fill="var(--dcc-card)"
            stroke={resolvedAccent}
            strokeWidth={strokeW}
            strokeLinejoin="round"
          />
        )}
        {resolvedShape === 'rounded-square' && (
          <rect
            x="3"
            y="3"
            width="18"
            height="18"
            rx="5.5"
            fill="var(--dcc-card)"
            stroke={resolvedAccent}
            strokeWidth={strokeW}
          />
        )}
        <text
          x="12"
          y={resolvedShape === 'triangle' ? '16.4' : '15.2'}
          textAnchor="middle"
          fontSize="9.5"
          fontWeight="600"
          fill="var(--dcc-text)"
          style={{ fontFamily: 'var(--dcc-font-mono)' }}
        >
          {monogram}
        </text>
      </svg>
      {running && (
        <span className="dcc-pulse absolute -bottom-0.5 -right-0.5 h-2 w-2 rounded-full border border-[var(--dcc-sidebar)] bg-[#38bdf8]" />
      )}
    </span>
  );
}

export function BotActivityDots({ className = '' }: { className?: string }) {
  return (
    <span
      className={`inline-flex items-center gap-[2.5px] ${className}`}
      aria-label="运行中"
      title="运行中"
    >
      <span className="dcc-bot-dot-1 h-[4px] w-[4px] rounded-full bg-[#38bdf8]" />
      <span className="dcc-bot-dot-2 h-[4px] w-[4px] rounded-full bg-[#38bdf8]" />
      <span className="dcc-bot-dot-3 h-[4px] w-[4px] rounded-full bg-[#38bdf8]" />
    </span>
  );
}
