import { HandoverControlIcon, Orbit3dIcon, PauseStreamIcon, PlayStreamIcon } from '@auroraview/icons/ui';
import type { ScreenCommand } from '@dcc-mcp/agent-screen';
import { Scan } from 'lucide-react';

const commandIcons = {
  pause: PauseStreamIcon,
  take: HandoverControlIcon,
  resume: PlayStreamIcon,
  perspective: Orbit3dIcon,
};

/** The enclosing screen control supplies the localized action name. */
export function ScreenCommandIcon({ action, size }: { action: ScreenCommand; size: number }) {
  if (action === 'front' || action === 'side') {
    return <Scan size={size} aria-hidden className="shrink-0" />;
  }
  const Icon = commandIcons[action];
  return <Icon decorative size={size} className="shrink-0" />;
}
