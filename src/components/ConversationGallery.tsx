import type { ComponentProps } from 'react';
import { useOverlayOcclusion } from '../lib/useOverlayOcclusion';
import { Gallery, PreviewGuard } from '../vendor/conversation/Gallery';

export function NativePreviewGuard() {
  useOverlayOcclusion(true);
  return null;
}

export function ConversationGallery(props: ComponentProps<typeof Gallery>) {
  return <PreviewGuard.Provider value={NativePreviewGuard}>
    <Gallery {...props} />
  </PreviewGuard.Provider>;
}
