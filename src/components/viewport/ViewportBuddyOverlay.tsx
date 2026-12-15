import { useEffect, useRef } from 'react';
import type { ActiveBuddyDispatch } from '../../lib/buddyDispatchBridge';
import {
  BrowserSwarmOverlay,
  VOXY_DEFAULT_SKIN,
  type SwarmCursorImpression,
  type SwarmCursorTool,
} from '../../vendor/cua/swarm-overlay';

interface ViewportBuddyOverlayProps {
  dispatch: ActiveBuddyDispatch | null;
  compact?: boolean;
  suppressed?: boolean;
}

const ROLE_DISPLAY_NAME: Record<string, string> = {
  lead: 'Voxy · 主控',
  model: 'Voxy · 建模',
  rig: 'Voxy · 绑定',
  skin: 'Voxy · 蒙皮',
  anim: 'Voxy · 动画',
  param: 'Voxy · 解算',
  lookdev: 'Voxy · 关卡',
  code: 'Voxy · 研发',
};

const ROLE_COLOR: Record<string, string> = {
  lead: '#16B9E6',
  model: '#16B9E6',
  rig: '#149C9C',
  skin: '#38BDF8',
  anim: '#0A74DA',
  param: '#F59E0B',
  lookdev: '#38BDF8',
  code: '#10B981',
};

function resolveImpression(dispatch: ActiveBuddyDispatch): SwarmCursorImpression {
  if (dispatch.status === 'done') return 'done';
  if (dispatch.status === 'failed') return 'warn';
  if (dispatch.impression) return dispatch.impression as SwarmCursorImpression;
  if (dispatch.toolKind === 'cua') return 'click';
  switch (dispatch.role) {
    case 'model':
      return 'sculpt';
    case 'rig':
    case 'skin':
      return 'rig';
    case 'anim':
      return 'keyframe';
    case 'param':
      return 'sim';
    case 'lookdev':
      return 'light';
    default:
      return 'select';
  }
}

function resolveSwarmTool(dispatch: ActiveBuddyDispatch): SwarmCursorTool {
  if (dispatch.toolKind === 'cua') return 'click';
  switch (dispatch.role) {
    case 'model':
      return 'brush';
    case 'rig':
    case 'skin':
      return 'rig_axis';
    case 'param':
      return 'node_wire';
    default:
      return 'pointer';
  }
}

function compactVerb(label: string, compact: boolean): string {
  const clean = label.replace(/^(?:Blender|Maya|Houdini|Unreal|UE5?)\s*[\d.]*\s*[·:-]\s*/i, '').trim();
  const maxLen = compact ? 14 : 24;
  return clean.length > maxLen ? `${clean.slice(0, maxLen - 1)}…` : clean;
}

/**
 * Native-grade DCC Viewport Agent Buddy Overlay.
 *
 * Directly reuses the shared `BrowserSwarmOverlay` engine (`dcc-cua.swarm-cursor.v1` /
 * `dcc-cua.skin.v1` Shadow DOM renderer from `dcc-cua`), matching the exact in-DCC
 * `agent-buddy-daemon` & browser extension visual language:
 * - Sculpted 2.5D Voxy SubD Default Cube with spring physics, live SubD corner morphing,
 *   eye gaze tracking toward active 3D geometry, laser click rays, and voxel bursts
 * - Subtle breathing frame border + sleek inline progress bar pill (zero heavy floating card)
 * - Strictly dispatch-only: cleared immediately when idle, suppressed, or unmounted.
 */
export function ViewportBuddyOverlay({
  dispatch,
  compact = false,
  suppressed = false,
}: ViewportBuddyOverlayProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<BrowserSwarmOverlay | null>(null);
  const activeAgentIdRef = useRef<string | null>(null);

  const isActive = Boolean(dispatch && !suppressed);

  // Mount container-scoped BrowserSwarmOverlay whenever host container is active
  useEffect(() => {
    const container = hostRef.current;
    if (!isActive || !container) return;
    const overlay = new BrowserSwarmOverlay({ container });
    overlay.configure({
      skin: VOXY_DEFAULT_SKIN,
      dock: compact ? 'frame' : 'hud',
      hud_title: 'AGENT BUDDY',
      cursor_scale: compact ? 0.78 : 0.92,
      font_scale: compact ? 0.86 : 0.94,
      adaptive_resolution: true,
      reference_height: 760,
    });
    overlayRef.current = overlay;
    return () => {
      overlay.destroy();
      overlayRef.current = null;
      activeAgentIdRef.current = null;
    };
  }, [compact, isActive]);

  // Forward live dispatch telemetry into BrowserSwarmOverlay using `dcc-cua.swarm-cursor.v1`
  useEffect(() => {
    const overlay = overlayRef.current;
    if (!overlay || !isActive || !dispatch) return;

    const prefersReducedMotion =
      typeof window !== 'undefined' &&
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;

    const agentId = `buddy:${dispatch.dccApp || 'dcc'}:${dispatch.role}`;
    if (activeAgentIdRef.current && activeAgentIdRef.current !== agentId) {
      overlay.push({
        agent_id: activeAgentIdRef.current,
        x: 0.5,
        y: 0.5,
        remove: true,
      });
    }
    activeAgentIdRef.current = agentId;

    const x =
      typeof dispatch.focusX === 'number'
        ? dispatch.focusX
        : compact
          ? 0.72
          : 0.64;
    const y =
      typeof dispatch.focusY === 'number'
        ? dispatch.focusY
        : compact
          ? 0.56
          : 0.48;

    // Gaze straight toward the active 3D subject in the viewport center unless overridden
    const lookX =
      typeof dispatch.lookAtX === 'number'
        ? dispatch.lookAtX
        : Math.max(0.18, Math.min(0.82, x > 0.52 ? x - 0.16 : x + 0.16));
    const lookY =
      typeof dispatch.lookAtY === 'number'
        ? dispatch.lookAtY
        : Math.max(0.24, Math.min(0.78, y + 0.05));

    const impression = resolveImpression(dispatch);
    const mood =
      dispatch.status === 'done'
        ? 'happy'
        : dispatch.status === 'failed'
          ? 'warn'
          : 'work';

    const color =
      dispatch.status === 'done'
        ? '#10B981'
        : dispatch.status === 'failed'
          ? '#EF4444'
          : ROLE_COLOR[dispatch.role] || '#16B9E6';

    const transportTag = dispatch.toolKind === 'cua' ? 'CUA' : 'MCP';
    overlay.configure({
      dock: compact ? 'frame' : 'hud',
      hud_title: `${transportTag} · ${(dispatch.dccApp || 'DCC').toUpperCase()}`,
      metrics_text:
        typeof dispatch.progress === 'number'
          ? `${Math.round(dispatch.progress * 100)}%`
          : dispatch.status === 'done'
            ? 'VERIFIED'
            : 'LIVE',
      cursor_scale: compact ? 0.76 : 0.92,
      font_scale: compact ? 0.84 : 0.94,
    });

    overlay.push({
      agent_id: agentId,
      name: ROLE_DISPLAY_NAME[dispatch.role] || 'Voxy',
      role: dispatch.role,
      color,
      space: 'window_normalized',
      x,
      y,
      look_at: [lookX, lookY],
      click_ray_target:
        !prefersReducedMotion && (dispatch.clickRay || dispatch.toolKind === 'cua')
          ? [lookX, lookY]
          : undefined,
      tool: resolveSwarmTool(dispatch),
      verb: compactVerb(dispatch.label, compact),
      thought: !compact ? dispatch.thought : undefined,
      progress:
        typeof dispatch.progress === 'number'
          ? dispatch.progress
          : dispatch.status === 'done'
            ? 1
            : undefined,
      mood,
      effect: !prefersReducedMotion && dispatch.status === 'running' ? 'pulse' : 'none',
      signal: {
        domain: 'dcc',
        impression,
        modifier: dispatch.modifier,
        subd_level: dispatch.subdLevel,
        wireframe: dispatch.wireframe,
        badge: dispatch.toolKind === 'cua' ? 'CUA' : undefined,
      },
      ttl_ms: 15000,
    });
  }, [dispatch, compact, isActive]);

  if (!dispatch || suppressed) {
    return null;
  }

  return (
    <div
      ref={hostRef}
      data-testid="viewport-buddy-overlay"
      data-buddy-engine="dcc-cua-swarm-overlay"
      data-buddy-status={dispatch.status}
      data-buddy-kind={dispatch.toolKind}
      data-buddy-role={dispatch.role}
      className="pointer-events-none absolute inset-0 z-20 overflow-hidden select-none"
    />
  );
}
