import { LoadingManager } from 'three';

/** A single file selection does not authorize fetching referenced files or remote textures. */
export function localModelResources(fileUrl: string): LoadingManager {
  const manager = new LoadingManager();
  manager.setURLModifier((resource) => {
    // Embedded glTF and FBX textures are materialized as object URLs by Three.js.
    if (resource === fileUrl || /^(?:data|blob):/i.test(resource)) return resource;
    throw new Error('模型引用了外部资源，请使用内嵌资源的 GLB 文件。');
  });
  return manager;
}
