import type { ReactNode } from 'react';
import { AgentDccIcon, AgentHostIcon, AgentIconProvider } from '@auroraview/agent-ui/icons';
import type { AgentHostIconResolver } from '@auroraview/agent-ui/icon-pack';
import {
  DCC_ECOSYSTEM_CATALOG,
  DCC_OFFICIAL_LOGO_MAP,
  normalizeDccKey,
  type DccCatalogProduct,
} from '../config/dccCatalog';

export { DCC_ECOSYSTEM_CATALOG, DCC_OFFICIAL_LOGO_MAP, normalizeDccKey, type DccCatalogProduct };

export interface DccBrandLogoProps {
  dccApp: string;
  size?: number;
  className?: string;
  /** Installed integrations can supply their original label and a distinct missing-asset glyph. */
  fallbackLabel?: string;
  fallbackIcon?: ReactNode;
  iconLabel?: (name: string) => string;
}

export function resolveDccReferenceMeta(
  rawRef: string,
  liveInstances?: Array<{
    id: string;
    name: string;
    dccApp: string;
    endpointUrl?: string;
    protocol?: string;
    scene?: string;
  }>,
): {
  dccId: string;
  displayName: string;
  online: boolean;
  instanceName?: string;
  endpointUrl?: string;
  scene?: string;
} {
  const trimmed = String(rawRef || '').trim().replace(/^@+/, '');
  const liveMatch = (liveInstances || []).find(
    (inst) => inst.id === trimmed || inst.name === trimmed,
  );
  if (liveMatch) {
    return {
      dccId: normalizeDccKey(liveMatch.dccApp),
      displayName: liveMatch.name,
      online: true,
      instanceName: liveMatch.name,
      endpointUrl: liveMatch.endpointUrl || liveMatch.protocol,
      scene: liveMatch.scene,
    };
  }
  const stripped = trimmed.replace(/^dcc-target:/i, '');
  const key = normalizeDccKey(stripped);
  const byAppLive = (liveInstances || []).find((inst) => normalizeDccKey(inst.dccApp) === key);
  const catalogMatch =
    DCC_ECOSYSTEM_CATALOG.find((c) => c.id === stripped.toLowerCase()) ||
    DCC_ECOSYSTEM_CATALOG.find((c) => c.id === key);
  if (byAppLive) {
    return {
      dccId: key,
      displayName: byAppLive.name,
      online: true,
      instanceName: byAppLive.name,
      endpointUrl: byAppLive.endpointUrl || byAppLive.protocol,
      scene: byAppLive.scene,
    };
  }
  return {
    dccId: catalogMatch?.id || key || stripped,
    displayName: catalogMatch?.name || stripped || 'DCC',
    online: false,
  };
}

// Desktop owns authorized vendor files and display names. The SDK owns the tile, fallback and loading state.
const productNames = new Map(DCC_ECOSYSTEM_CATALOG.map(item => [item.id, item.name]));

export const resolveDesktopIcon: AgentHostIconResolver = (kind, id) => {
  if (kind !== 'dcc' || !Object.hasOwn(DCC_OFFICIAL_LOGO_MAP, id)) return;
  return { ...DCC_OFFICIAL_LOGO_MAP[id], label: productNames.get(id) ?? id };
};

export function DccBrandLogo({ dccApp, size = 16, className, fallbackLabel, fallbackIcon, iconLabel }: DccBrandLogoProps) {
  const id = normalizeDccKey(dccApp);
  const label = productNames.get(id) || fallbackLabel || dccApp || 'DCC';
  return <AgentIconProvider resolve={resolveDesktopIcon}>
    {fallbackIcon ? (
      <span role="img" aria-label={iconLabel?.(label) ?? label} title={label}
        className={['inline-flex shrink-0 items-center justify-center', className].filter(Boolean).join(' ')}
        style={{ width: size, height: size }}>
        <AgentHostIcon kind="dcc" name={id} size={size} decorative fallback={fallbackIcon} />
      </span>
    ) : <AgentDccIcon app={id} size={size} className={className} />}
  </AgentIconProvider>;
}
