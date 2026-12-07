import React from 'react';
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

export const DccBrandLogo: React.FC<DccBrandLogoProps> = ({
  dccApp,
  size = 16,
  className = '',
}) => {
  const key = normalizeDccKey(dccApp);
  const catalogMatch = DCC_ECOSYSTEM_CATALOG.find((p) => p.id === key);
  const officialLogo = DCC_OFFICIAL_LOGO_MAP[key];
  const radiusPx = Math.max(3.5, Math.round(size * 0.23 * 10) / 10);

  if (officialLogo) {
    const innerPad = officialLogo.pad ? Math.max(1.5, Math.round(size * 0.11 * 10) / 10) : 0;
    return (
      <span
        style={{
          width: size,
          height: size,
          borderRadius: `${radiusPx}px`,
          padding: innerPad ? `${innerPad}px` : undefined,
          background: officialLogo.tileBg ?? 'transparent',
        }}
        className={`inline-flex shrink-0 items-center justify-center overflow-hidden select-none ${
          officialLogo.tileBg ? 'ring-1 ring-inset ring-white/12' : ''
        } ${className}`}
        title={catalogMatch?.name || dccApp}
      >
        <img
          src={officialLogo.src}
          alt={catalogMatch?.name || dccApp}
          width={size}
          height={size}
          loading="eager"
          decoding="async"
          draggable={false}
          className="h-full w-full object-contain"
        />
      </span>
    );
  }

  const label = catalogMatch
    ? catalogMatch.monogram
    : dccApp
      ? dccApp.slice(0, 2).toUpperCase()
      : 'DC';
  const bg = catalogMatch ? catalogMatch.bg : '#232630';
  const fg = catalogMatch ? catalogMatch.fg : '#93c5fd';

  return (
    <span
      style={{
        width: size,
        height: size,
        borderRadius: `${radiusPx}px`,
        background: bg,
        color: fg,
        fontSize: `${Math.max(8, Math.round(size * 0.48))}px`,
      }}
      className={`inline-grid shrink-0 place-items-center border border-white/12 font-mono-tabular font-bold leading-none select-none ${className}`}
      title={catalogMatch?.name || dccApp}
    >
      {label}
    </span>
  );
};
