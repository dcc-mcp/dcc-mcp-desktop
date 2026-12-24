export type Scene = { name: string; objects: unknown[] };
export const requestedDcc = "blender";
export const autoRoute = false;
export function describeScene(scene: Scene) {
  return `Scene: ${scene.name}\n${scene.objects.length} objects`;
}
