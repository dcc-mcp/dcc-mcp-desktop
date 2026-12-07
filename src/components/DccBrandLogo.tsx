import React from 'react';

export interface DccCatalogProduct {
  id: string;
  name: string;
  category: '3d' | 'fx' | 'engine' | 'comp' | 'pipeline';
  categoryLabel: string;
  monogram: string;
  bg: string;
  fg: string;
  logoSrc?: string;
}

/**
 * Curated official multi-color vector SVGs and verified vendor marks stored locally in `public/dcc-logos/`.
 * Rendered offline with zero network latency and crisp vector scaling from 12px pills up to 48px cards.
 */
export const DCC_OFFICIAL_LOGO_MAP: Record<string, { src: string; pad?: boolean; tileBg?: string }> = {
  maya: { src: '/dcc-logos/maya.svg', pad: true, tileBg: '#0c2228' },
  '3dsmax': { src: '/dcc-logos/3dsmax.svg' },
  blender: { src: '/dcc-logos/blender.svg', pad: true, tileBg: '#231810' },
  c4d: { src: '/dcc-logos/c4d.svg', pad: true, tileBg: '#121933' },
  zbrush: { src: '/dcc-logos/zbrush.jpg' },
  motionbuilder: { src: '/dcc-logos/autodesk.svg', pad: true, tileBg: '#0f252c' },
  blockbench: { src: '/dcc-logos/blockbench.svg', pad: true, tileBg: '#132235' },
  marmoset: { src: '/dcc-logos/marmoset.png' },
  sketchup: { src: '/dcc-logos/sketchup.svg', pad: true, tileBg: '#102538' },
  houdini: { src: '/dcc-logos/houdini.svg' },
  katana: { src: '/dcc-logos/katana.png', pad: true, tileBg: '#1f190c' },
  unreal: { src: '/dcc-logos/unreal.svg' },
  unity: { src: '/dcc-logos/unity.svg' },
  godot: { src: '/dcc-logos/godot.svg', pad: true, tileBg: '#132334' },
  omniverse: { src: '/dcc-logos/omniverse.svg', pad: true, tileBg: '#152411' },
  wwise: { src: '/dcc-logos/wwise.png' },
  tiled: { src: '/dcc-logos/tiled.png' },
  nuke: { src: '/dcc-logos/nuke.png', pad: true, tileBg: '#211b0b' },
  'substance-painter': { src: '/dcc-logos/substance-painter.svg' },
  'substance-designer': { src: '/dcc-logos/substance-designer.svg' },
  'material-maker': { src: '/dcc-logos/material-maker.png' },
  photoshop: { src: '/dcc-logos/photoshop.svg' },
  'after-effects': { src: '/dcc-logos/after-effects.svg' },
  premiere: { src: '/dcc-logos/premiere.svg' },
  illustrator: { src: '/dcc-logos/illustrator.svg' },
  davinci: { src: '/dcc-logos/davinci.svg' },
  krita: { src: '/dcc-logos/krita.svg' },
  gimp: { src: '/dcc-logos/gimp.png', pad: true, tileBg: '#241e18' },
  comfyui: { src: '/dcc-logos/comfyui.svg' },
  shotgrid: { src: '/dcc-logos/autodesk.svg', pad: true, tileBg: '#102330' },
  renderdoc: { src: '/dcc-logos/renderdoc.svg' },
  freecad: { src: '/dcc-logos/freecad.svg', pad: true, tileBg: '#1f1820' },
  openusd: { src: '/dcc-logos/openusd.svg', pad: true, tileBg: '#12222e' },
  rhino: { src: '/dcc-logos/rhino.svg', pad: true, tileBg: '#1e2026' },
};

export const DCC_ECOSYSTEM_CATALOG: DccCatalogProduct[] = [
  // 1. 3D Modeling, Rigging & Animation (12)
  { id: 'maya', name: 'Autodesk Maya', category: '3d', categoryLabel: '三维建模与动画', monogram: 'M', bg: '#0d2b30', fg: '#22d3ee', logoSrc: '/dcc-logos/maya.svg' },
  { id: '3dsmax', name: 'Autodesk 3ds Max', category: '3d', categoryLabel: '三维建模与动画', monogram: '3M', bg: '#0f292a', fg: '#2dd4bf', logoSrc: '/dcc-logos/3dsmax.svg' },
  { id: 'blender', name: 'Blender', category: '3d', categoryLabel: '三维建模与动画', monogram: 'Bl', bg: '#291a10', fg: '#f97316', logoSrc: '/dcc-logos/blender.svg' },
  { id: 'c4d', name: 'Cinema 4D', category: '3d', categoryLabel: '三维建模与动画', monogram: 'C4', bg: '#151b36', fg: '#818cf8', logoSrc: '/dcc-logos/c4d.svg' },
  { id: 'zbrush', name: 'Maxon ZBrush', category: '3d', categoryLabel: '三维建模与动画', monogram: 'ZB', bg: '#241a18', fg: '#fb923c', logoSrc: '/dcc-logos/zbrush.jpg' },
  { id: 'motionbuilder', name: 'MotionBuilder', category: '3d', categoryLabel: '三维建模与动画', monogram: 'MB', bg: '#112826', fg: '#34d399', logoSrc: '/dcc-logos/autodesk.svg' },
  { id: 'modo', name: 'Foundry Modo', category: '3d', categoryLabel: '三维建模与动画', monogram: 'Mo', bg: '#272212', fg: '#facc15' },
  { id: 'cascadeur', name: 'Cascadeur', category: '3d', categoryLabel: '三维建模与动画', monogram: 'Cs', bg: '#182433', fg: '#60a5fa' },
  { id: 'blockbench', name: 'Blockbench', category: '3d', categoryLabel: '三维建模与动画', monogram: 'Bb', bg: '#172536', fg: '#38bdf8', logoSrc: '/dcc-logos/blockbench.svg' },
  { id: 'sketchup', name: 'SketchUp', category: '3d', categoryLabel: '三维建模与动画', monogram: 'SU', bg: '#102538', fg: '#38bdf8', logoSrc: '/dcc-logos/sketchup.svg' },
  { id: 'nomad', name: 'Nomad Sculpt', category: '3d', categoryLabel: '三维建模与动画', monogram: 'Nm', bg: '#261e18', fg: '#fdba74' },
  { id: 'marmoset', name: 'Marmoset Toolbag', category: '3d', categoryLabel: '三维建模与动画', monogram: 'TB', bg: '#2b161a', fg: '#f87171', logoSrc: '/dcc-logos/marmoset.png' },

  // 2. FX, Cloth, Foliage & Lookdev Lighting (10)
  { id: 'houdini', name: 'SideFX Houdini', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'H', bg: '#2c1608', fg: '#fb923c', logoSrc: '/dcc-logos/houdini.svg' },
  { id: 'marvelous', name: 'Marvelous Designer', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'MD', bg: '#282210', fg: '#fde047' },
  { id: 'clo3d', name: 'CLO 3D', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'CL', bg: '#1f2329', fg: '#e2e8f0' },
  { id: 'speedtree', name: 'SpeedTree', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'ST', bg: '#13281c', fg: '#4ade80' },
  { id: 'katana', name: 'Foundry Katana', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'Kt', bg: '#292110', fg: '#fbbf24', logoSrc: '/dcc-logos/katana.png' },
  { id: 'gaffer', name: 'Gaffer', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'Gf', bg: '#162724', fg: '#5eead4' },
  { id: 'clarisse', name: 'Isotropix Clarisse', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'Cl', bg: '#231a2e', fg: '#c084fc' },
  { id: 'embergen', name: 'JangaFX EmberGen', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'EG', bg: '#2e1610', fg: '#fb7185' },
  { id: 'liquigen', name: 'JangaFX LiquiGen', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'LG', bg: '#122634', fg: '#38bdf8' },
  { id: 'gaeaea', name: 'QuadSpinner Gaea', category: 'fx', categoryLabel: '特效解算与灯光', monogram: 'Ga', bg: '#1c2618', fg: '#a3e635' },

  // 3. Real-Time Game Engines & World Editors (6)
  { id: 'unreal', name: 'Unreal Engine', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'UE', bg: '#1b1c21', fg: '#f4f4f5', logoSrc: '/dcc-logos/unreal.svg' },
  { id: 'unity', name: 'Unity Editor', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'Un', bg: '#1f2024', fg: '#d4d4d8', logoSrc: '/dcc-logos/unity.svg' },
  { id: 'godot', name: 'Godot Engine', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'Gd', bg: '#142536', fg: '#60a5fa', logoSrc: '/dcc-logos/godot.svg' },
  { id: 'o3de', name: 'Open 3D Engine', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'O3', bg: '#172133', fg: '#93c5fd' },
  { id: 'omniverse', name: 'NVIDIA Omniverse', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'OV', bg: '#172914', fg: '#84cc16', logoSrc: '/dcc-logos/omniverse.svg' },
  { id: 'touchdesigner', name: 'TouchDesigner', category: 'engine', categoryLabel: '实时游戏与世界引擎', monogram: 'TD', bg: '#1a232e', fg: '#7dd3fc' },

  // 4. Texturing, 2D, Compositing & Color (9)
  { id: 'nuke', name: 'Foundry Nuke', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Nk', bg: '#2b220e', fg: '#facc15', logoSrc: '/dcc-logos/nuke.png' },
  { id: 'substance-painter', name: 'Substance 3D Painter', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Pt', bg: '#261419', fg: '#fb7185', logoSrc: '/dcc-logos/substance-painter.svg' },
  { id: 'substance-designer', name: 'Substance 3D Designer', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Ds', bg: '#281712', fg: '#f97316', logoSrc: '/dcc-logos/substance-designer.svg' },
  { id: 'mari', name: 'Foundry Mari', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Mr', bg: '#291f12', fg: '#fbbf24' },
  { id: 'photoshop', name: 'Adobe Photoshop', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Ps', bg: '#0c2238', fg: '#38bdf8', logoSrc: '/dcc-logos/photoshop.svg' },
  { id: 'after-effects', name: 'Adobe After Effects', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Ae', bg: '#1d1736', fg: '#a78bfa', logoSrc: '/dcc-logos/after-effects.svg' },
  { id: 'premiere', name: 'Adobe Premiere Pro', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Pr', bg: '#201638', fg: '#c4b5fd', logoSrc: '/dcc-logos/premiere.svg' },
  { id: 'davinci', name: 'DaVinci Resolve', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'DR', bg: '#19222d', fg: '#93c5fd', logoSrc: '/dcc-logos/davinci.svg' },
  { id: 'krita', name: 'Krita', category: 'comp', categoryLabel: '贴图合成与调色', monogram: 'Kr', bg: '#23172e', fg: '#e879f9', logoSrc: '/dcc-logos/krita.svg' },

  // 5. CAD, Pipeline, Review & AI Nodes (6) -> Total: 43 DCC / Studio Products!
  { id: 'comfyui', name: 'ComfyUI', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'CF', bg: '#17232b', fg: '#67e8f9', logoSrc: '/dcc-logos/comfyui.svg' },
  { id: 'shotgrid', name: 'Flow Production Tracking', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'SG', bg: '#12262e', fg: '#38bdf8', logoSrc: '/dcc-logos/autodesk.svg' },
  { id: 'renderdoc', name: 'RenderDoc', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'RD', bg: '#192820', fg: '#6ee7b7', logoSrc: '/dcc-logos/renderdoc.svg' },
  { id: 'freecad', name: 'FreeCAD', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'FC', bg: '#2b191c', fg: '#fca5a5', logoSrc: '/dcc-logos/freecad.svg' },
  { id: 'openusd', name: 'OpenUSD', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'US', bg: '#12222e', fg: '#38bdf8', logoSrc: '/dcc-logos/openusd.svg' },
  { id: 'rhino', name: 'Rhino 3D', category: 'pipeline', categoryLabel: 'CAD 与制片管线', monogram: 'Rh', bg: '#212226', fg: '#e4e4e7', logoSrc: '/dcc-logos/rhino.svg' },
];

export interface DccBrandLogoProps {
  dccApp: string;
  size?: number;
  className?: string;
}

export function normalizeDccKey(raw: string | null | undefined): string {
  const s = String(raw || '')
    .toLowerCase()
    .trim()
    .replace(/^@+/, '')
    .replace(/^dcc-target:/, '');
  if (s.includes('maya')) return 'maya';
  if (s.includes('houdini')) return 'houdini';
  if (s.includes('blender')) return 'blender';
  if (s.includes('unreal') || s === 'ue' || s === 'ue5') return 'unreal';
  if (s.includes('max') || s.includes('3ds')) return '3dsmax';
  if (s.includes('nuke')) return 'nuke';
  if (s.includes('designer') && s.includes('substance')) return 'substance-designer';
  if (s.includes('painter') || s.includes('substance')) return 'substance-painter';
  if (s.includes('c4d') || s.includes('cinema')) return 'c4d';
  if (s.includes('zbrush')) return 'zbrush';
  if (s.includes('marvelous')) return 'marvelous';
  if (s.includes('speedtree')) return 'speedtree';
  if (s.includes('katana')) return 'katana';
  if (s.includes('gaffer')) return 'gaffer';
  if (s.includes('clarisse')) return 'clarisse';
  if (s.includes('mari')) return 'mari';
  if (s.includes('photoshop') || s === 'ps') return 'photoshop';
  if (s.includes('after') || s === 'ae') return 'after-effects';
  if (s.includes('premiere') || s === 'pr') return 'premiere';
  if (s.includes('illustrator') || s === 'ai') return 'illustrator';
  if (s.includes('davinci') || s.includes('resolve')) return 'davinci';
  if (s.includes('unity')) return 'unity';
  if (s.includes('godot')) return 'godot';
  if (s.includes('omniverse')) return 'omniverse';
  if (s.includes('comfy')) return 'comfyui';
  if (s.includes('shotgrid') || s.includes('fpt')) return 'shotgrid';
  if (s.includes('renderdoc')) return 'renderdoc';
  if (s.includes('freecad')) return 'freecad';
  if (s.includes('openusd') || s === 'usd') return 'openusd';
  if (s.includes('sketchup')) return 'sketchup';
  if (s.includes('rhino')) return 'rhino';
  if (s.includes('krita')) return 'krita';
  if (s.includes('gimp')) return 'gimp';
  if (s.includes('blockbench')) return 'blockbench';
  if (s.includes('marmoset') || s.includes('toolbag')) return 'marmoset';
  if (s.includes('material-maker') || s.includes('materialmaker')) return 'material-maker';
  if (s.includes('tiled')) return 'tiled';
  if (s.includes('wwise')) return 'wwise';
  if (s.includes('motionbuilder') || s.includes('mobu')) return 'motionbuilder';
  return s || 'dcc';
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
