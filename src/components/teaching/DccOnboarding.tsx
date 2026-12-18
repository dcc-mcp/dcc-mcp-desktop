import { useWorkbenchStore } from '../../stores/useWorkbenchStore';
import ConnectionForm, { type ConnectionActions } from './ConnectionForm';

export default function DccOnboarding(props: ConnectionActions) {
  const instances = useWorkbenchStore((s) => s.instances);
  const windows = useWorkbenchStore((s) => s.runningDccWindows);
  const activeId = useWorkbenchStore((s) => s.activeBoundDccId);
  const bind = useWorkbenchStore((s) => s.setActiveBoundDccId);
  const openSetup = useWorkbenchStore((s) => s.openDccSetupDrawer);
  const refresh = useWorkbenchStore((s) => s.refreshLiveDccs);
  return <ConnectionForm {...props} instances={instances} windows={windows} activeId={activeId}
    bind={bind} openSetup={openSetup} refreshInstances={refresh} />;
}
