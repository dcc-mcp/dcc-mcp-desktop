export interface CanvasNode {
  id: string;
  title: string;
  position: [number, number];
  size: [number, number];
}

export interface CanvasTopology {
  document_id?: string;
  nodes: CanvasNode[];
  links: Array<{ source: string; target: string }>;
}

export type CanvasState = { status: 'idle'; canvas: null } | { status: 'live'; canvas: CanvasTopology };

export interface LiveUnrealCanvas {
  instanceId: string;
  label: string;
  graph: CanvasTopology;
}

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown> : undefined;
}

function pair(value: unknown, min: number, max: number): value is [number, number] {
  return Array.isArray(value) && value.length === 2 && value.every((part) =>
    typeof part === 'number' && Number.isFinite(part) && part >= min && part <= max);
}

export function parseUnrealCanvasReceipt(value: unknown, instanceId: string): CanvasState {
  const receipt = record(value);
  if (record(record(receipt?._meta)?.dcc)?.instance_id !== instanceId || receipt?.success === false) {
    throw new Error('Gateway did not confirm the Unreal instance');
  }
  const output = record(receipt?.output);
  const snapshot = record(output?.context ?? receipt?.context);
  if (output?.success === false) throw new Error('Unreal Canvas request failed');
  if (snapshot?.status === 'idle' && snapshot.canvas === null) return { status: 'idle', canvas: null };
  const canvas = record(snapshot?.canvas);
  const id = canvas?.document_id;
  const invalid = () => new Error('Unreal Canvas returned an invalid snapshot');
  if (snapshot?.status !== 'live' || typeof id !== 'string' || !id || id.length > 128
      || !Array.isArray(canvas?.nodes) || canvas.nodes.length > 400
      || !Array.isArray(canvas.links) || canvas.links.length > 800) {
    throw invalid();
  }
  const nodeIds = new Set<string>();
  const nodes = canvas.nodes.map((value: unknown): CanvasNode => {
    const node = record(value);
    if (typeof node?.id !== 'string' || !node.id || node.id.length > 128 || nodeIds.has(node.id)
        || typeof node.title !== 'string' || node.title.length > 96
        || !pair(node.position, -1000000, 1000000) || !pair(node.size, 1, 10000)) throw invalid();
    nodeIds.add(node.id);
    return { id: node.id, title: node.title, position: node.position, size: node.size };
  });
  const links = canvas.links.map((value: unknown) => {
    const link = record(value);
    if (typeof link?.source !== 'string' || typeof link.target !== 'string'
        || !nodeIds.has(link.source) || !nodeIds.has(link.target)) throw invalid();
    return { source: link.source, target: link.target };
  });
  return { status: 'live', canvas: { document_id: id, nodes, links } };
}

export function supportsUnrealCanvas(version: string): boolean {
  const [major, minor] = version.split('.', 2).map(Number);
  return major > 5 || (major === 5 && minor >= 9);
}
