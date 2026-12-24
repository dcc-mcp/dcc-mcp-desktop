export interface BlenderObjectLink {
  instanceId: string;
  target: string;
  ref?: string;
  scope?: string;
  frame: boolean;
}
export function blenderObjectLink(uri: string): BlenderObjectLink | null;
export function blenderReference(params: URLSearchParams): Partial<BlenderObjectLink>;
export function validBlenderRef(value: unknown): value is string;
