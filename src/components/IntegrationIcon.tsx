import { Bot, Box } from 'lucide-react';
import { agentBrandMark } from './agentBrandMarks';
import { DccBrandLogo } from './DccBrandLogo';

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
    .replace(/-\d+$/, '');
}

export default function IntegrationIcon({
  kind,
  integrationId,
  size = 32,
  muted = false,
}: IntegrationIconProps) {
  if (kind === 'agent') {
    const mark = agentBrandMark(normalizeIntegrationId(integrationId));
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

  // Preserve gateway underscores (e.g. substance3d_designer) until catalog lookup.
  return (
    <DccBrandLogo dccApp={integrationId.trim().replace(/^local-/i, '')}
      size={size} className={muted ? 'opacity-45 grayscale' : ''}
      fallbackLabel={integrationId} iconLabel={name => name + ' icon'}
      fallbackIcon={<Box size={Math.max(14, size - 8)} aria-hidden="true" className="text-[var(--dcc-secondary)]" />} />
  );
}
