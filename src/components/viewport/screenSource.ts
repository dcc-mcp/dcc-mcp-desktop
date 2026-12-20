import type { BuddyInstance } from '../../types/workbench';

export type ScreenSource = 'virtual' | 'local' | 'remote';

export function resolveScreenSource(instance?: Pick<BuddyInstance, 'source' | 'transport'>): Exclude<ScreenSource, 'virtual'> {
  const metadata = `${instance?.source ?? ''} ${instance?.transport ?? ''}`.toLowerCase();
  return /remote|lan|gateway/.test(metadata) ? 'remote' : 'local';
}
