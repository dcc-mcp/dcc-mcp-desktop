
import { useEffect, useRef, useState } from 'react';
import type { CanvasState, CanvasTopology, LiveUnrealCanvas } from '../../../api/liveCanvas';
import { errorMessage, read, type Connection, type DccInstance } from './client';

function WorkflowGraph({ graph, label }: { graph: CanvasTopology; label: string }) {
  const element = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const ctx = element.current?.getContext('2d');
    if (!ctx) return;
    const width = 720;
    const height = 490;
    ctx.clearRect(0, 0, width, height);
    if (!graph.nodes.length) return;
    const minX = Math.min(...graph.nodes.map(({ position }) => position[0]));
    const minY = Math.min(...graph.nodes.map(({ position }) => position[1]));
    const maxX = Math.max(...graph.nodes.map(({ position, size }) => position[0] + size[0]));
    const maxY = Math.max(...graph.nodes.map(({ position, size }) => position[1] + size[1]));
    const scale = Math.min((width - 28) / Math.max(1, maxX - minX), (height - 28) / Math.max(1, maxY - minY), 1.7);
    const left = (width - (maxX - minX) * scale) / 2;
    const top = (height - (maxY - minY) * scale) / 2;
    const boxes = new Map(graph.nodes.map(({ id, title, position, size }) => [id, {
      title, x: left + (position[0] - minX) * scale, y: top + (position[1] - minY) * scale,
      w: Math.max(3, size[0] * scale), h: Math.max(3, size[1] * scale),
    }]));
    ctx.strokeStyle = '#849879';
    ctx.lineWidth = 1.5;
    for (const { source, target } of graph.links) {
      const from = boxes.get(source);
      const to = boxes.get(target);
      if (!from || !to) continue;
      const start = from.x + from.w;
      const middle = (start + to.x) / 2;
      const y1 = from.y + from.h * .5;
      const y2 = to.y + to.h * .5;
      ctx.beginPath();
      ctx.moveTo(start, y1);
      ctx.bezierCurveTo(middle, y1, middle, y2, to.x, y2);
      ctx.stroke();
    }
    ctx.font = '13px system-ui';
    ctx.textBaseline = 'middle';
    for (const { title, x, y, w, h } of boxes.values()) {
      ctx.fillStyle = '#212b2b';
      ctx.fillRect(x, y, w, h);
      ctx.strokeStyle = '#536761';
      ctx.strokeRect(x, y, w, h);
      if (w > 24 && h > 17) {
        ctx.fillStyle = '#e0e6e5';
        ctx.fillText(title, x + 6, y + 10, w - 12);
      }
    }
  }, [graph]);

  return <canvas ref={element} width={720} height={490} className="cm-scene-canvas"
    aria-label={`${label}，共 ${graph.nodes.length} 个节点`} />;
}

export function CanvasPreview({ graph, label }: { graph: CanvasTopology; label: string }) {
  return <>
    <div className="cm-scene-preview"><WorkflowGraph graph={graph} label={label} /></div>
    <p className="cm-scene-count">{graph.nodes.length} 个节点 · {graph.links.length} 条连线</p>
    <details><summary>节点列表</summary>
      <ul className="cm-object-list">{graph.nodes.map(({ id, title }) => <li key={id}><span>{title}</span></li>)}</ul>
    </details>
  </>;
}

export function UnrealCanvasPreview({ canvas }: { canvas: LiveUnrealCanvas }) {
  return <div className="cm-preview-body">
    <strong title={canvas.label}>Unreal Canvas · {canvas.label}</strong>
    <CanvasPreview graph={canvas.graph} label="Unreal Canvas" />
  </div>;
}

export default function LiveDccCanvas({ connection, target }: { connection: Connection; target: DccInstance }) {
  const [snapshot, setSnapshot] = useState<CanvasState>();
  const [error, setError] = useState('');
  const unreal = target.app === 'unreal';
  const label = unreal ? 'Unreal Canvas' : 'ComfyUI 工作流画布';

  useEffect(() => {
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      let interval = 1600;
      try {
        const state = await read<CanvasState>(connection, { kind: 'dcc_canvas', instance_id: target.id });
        if (!active) return;
        setSnapshot(state);
        setError('');
      } catch (cause) {
        if (!active) return;
        setSnapshot(undefined);
        setError(errorMessage(cause));
        interval = 4500;
      }
      if (active) timer = setTimeout(() => void poll(), interval);
    }
    void poll();
    return () => { active = false; clearTimeout(timer); };
  }, [connection, target.id]);

  return <>
    {error && <p role="alert" className="cm-error">{error}</p>}
    {!snapshot && !error && <p role="status">正在读取 {label}…</p>}
    {snapshot?.status === 'idle' && <p>{unreal ? '在该编辑器的 Unreal Canvas (Native) 标签页打开画布。'
      : '在 ComfyUI 的 Extensions → DCC-MCP 菜单开启画布共享。'}</p>}
    {snapshot?.status === 'live' && <CanvasPreview graph={snapshot.canvas} label={label} />}
  </>;
}
