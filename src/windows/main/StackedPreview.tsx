import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { PanelResizeHandle } from './PanelResizeHandle';
import { usePanelHeight } from './panelHeight';

export function StackedPreview({ available, children }: { available: number; children: ReactNode }) {
  const { t } = useTranslation();
  const size = usePanelHeight('stackedPreviewHeightPx', available);
  return <div className="dcc-stacked-preview flex min-h-0 shrink-0 flex-col overflow-hidden"
    style={available ? { height: size.value } : undefined}>
    {size.max > size.min &&
      <PanelResizeHandle axis="y" direction={-1} label={t('panelSize.previewHeight')} {...size.handle} />}
    <div className="flex min-h-0 flex-1">{children}</div>
  </div>;
}
