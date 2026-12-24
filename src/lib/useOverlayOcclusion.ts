import { useEffect } from 'react';
import { useWorkbenchStore } from '../stores/useWorkbenchStore';

/**
 * Registers an active HTML overlay (modal, drawer, popover, or menu) with the
 * centralized native WebView2 occlusion counter. Whenever `count > 0`, native
 * child WebView2 surfaces hide automatically so HWND airspace never clips UI.
 */
export function useOverlayOcclusion(active: boolean): void {
  useEffect(() => {
    if (!active) return undefined;
    const { pushOverlayOcclusion, popOverlayOcclusion } = useWorkbenchStore.getState();
    pushOverlayOcclusion();
    return () => {
      popOverlayOcclusion();
    };
  }, [active]);
}
