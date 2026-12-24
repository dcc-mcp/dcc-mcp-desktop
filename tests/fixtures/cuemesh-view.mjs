// CueMeshView tests render real composer controls, isolated from the native workbench.
export function installViewFixtures(builder) {
  builder.onResolve({ filter: /^lucide-react$/ }, () => ({ path: 'icons', namespace: 'view-control' }));
  builder.onResolve({ filter: /^\.\.\/stores\/useWorkbenchStore$/ }, ({ importer }) =>
    /[\\/]lib[\\/]useOverlayOcclusion\.ts$/.test(importer)
      ? { path: 'occlusion', namespace: 'view-control' } : undefined,
  );
  builder.onLoad({ filter: /.*/, namespace: 'view-control' }, ({ path }) => {
    if (path === 'occlusion') return { contents: `
      const state = {pushOverlayOcclusion() {}, popOverlayOcclusion() {}};
      export const useWorkbenchStore = {getState: () => state};
    `, loader: 'js' };
    return { contents: `
      import React from 'react';
      const Icon = () => React.createElement('i');
      export {Icon as Blocks, Icon as Bot, Icon as ChevronDown, Icon as Circle,
        Icon as Layers, Icon as ListChecks, Icon as PanelRight, Icon as Settings2,
        Icon as ShieldCheck, Icon as Sparkles, Icon as UsersRound, Icon as Waypoints};
    `, loader: 'js' };
  });
}
