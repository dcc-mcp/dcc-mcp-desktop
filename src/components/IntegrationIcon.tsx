import { Bot, Box } from 'lucide-react';
import { agentBrandMark } from './agentBrandMarks';
import {
  DCC_ECOSYSTEM_CATALOG,
  DCC_OFFICIAL_LOGO_MAP,
  normalizeDccKey,
} from './DccBrandLogo';

type IntegrationKind = 'agent' | 'dcc';

interface IntegrationIconProps {
  kind: IntegrationKind;
  integrationId: string;
  size?: number;
  muted?: boolean;
}

function normalizeIntegrationId(integrationId: string) {
  return integrationId
    .trim()
    .toLowerCase()
    .replace(/^local-/, '')
    .replace(/[_\s]+/g, '-')
    .replace(/-\d+$/, '')
    .replace(/-01$/, '');
}

export default function IntegrationIcon({
  kind,
  integrationId,
  size = 32,
  muted = false,
}: IntegrationIconProps) {
  const normalizedId = normalizeIntegrationId(integrationId);

  if (kind === 'agent') {
    const mark = agentBrandMark(normalizedId);
    const AgentGlyph = mark?.Icon;

    return (
      <span
        role="img"
        aria-label={mark?.label ?? integrationId}
        className={`inline-flex shrink-0 items-center justify-center leading-none ${muted ? 'opacity-45 grayscale' : ''}`}
        style={{ width: size, height: size }}
        title={integrationId}
      >
        {AgentGlyph ? (
          <AgentGlyph size={size} aria-hidden="true" />
        ) : (
          <Bot size={Math.max(15, size - 8)} aria-hidden="true" className="text-[var(--dcc-secondary)]" />
        )}
      </span>
    );
  }

  const dccKey = normalizeDccKey(normalizedId);
  const official = DCC_OFFICIAL_LOGO_MAP[dccKey];
  const catalog = DCC_ECOSYSTEM_CATALOG.find((item) => item.id === dccKey);
  const label = catalog?.name ?? integrationId;

  return (
    <span
      className={`inline-flex shrink-0 items-center justify-center overflow-hidden rounded-[7px] ${muted ? 'opacity-45 grayscale' : ''}`}
      style={{ width: size, height: size }}
      title={label}
      role="img"
      aria-label={`${label} icon`}
    >
      {official ? (
        <img
          src={official.src}
          alt=""
          width={size}
          height={size}
          loading="eager"
          decoding="async"
          draggable={false}
          className="h-full w-full object-contain p-1"
        />
      ) : (
        <Box size={Math.max(14, size - 8)} aria-hidden="true" className="text-[var(--dcc-secondary)]" />
      )}
    </span>
  );
}
