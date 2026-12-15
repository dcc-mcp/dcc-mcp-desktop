import { useEffect, useRef } from 'react';
import './viewportBuddyOverlay.css';
import type { ActiveBuddyDispatch } from '../../lib/buddyDispatchBridge';
import {
  BrowserSwarmOverlay,
  VOXY_DEFAULT_SKIN,
  type SwarmCursorImpression,
  type SwarmCursorTool,
} from '../../vendor/cua/swarm-overlay';

export interface ViewportOverlayBounds {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface ViewportBuddyOverlayProps {
  dispatch: ActiveBuddyDispatch | null;
  compact?: boolean;
  /** Grid tile count (1, 2, 4, 8, 16, 24) used to scale cursor cleanly for dense monitor walls. */
  tileDensity?: number;
  /** Optional rendered image rect inside parent stage so the buddy tracks painted frames accurately across zoom/DPI. */
  contentBounds?: ViewportOverlayBounds | null;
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
  tileDensity = 1,
  contentBounds = null,
  suppressed = false,
}: ViewportBuddyOverlayProps) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const overlayRef = useRef<BrowserSwarmOverlay | null>(null);
  const activeAgentIdRef = useRef<string | null>(null);

  const isActive = Boolean(dispatch && !suppressed);
  const isDenseWall = compact || tileDensity >= 4;
  const targetCursorScale =
    tileDensity >= 16 ? 0.52 : tileDensity >= 8 ? 0.62 : compact || tileDensity >= 4 ? 0.72 : 0.88;
  const targetFontScale =
    tileDensity >= 16 ? 0.72 : tileDensity >= 8 ? 0.78 : compact || tileDensity >= 4 ? 0.84 : 0.92;

  // Mount CSP-safe container-scoped BrowserSwarmOverlay whenever host container is active
  useEffect(() => {
    const container = hostRef.current;
    if (!isActive || !container) return;
    const overlay = new BrowserSwarmOverlay({ container, useLightDom: true });
    overlay.configure({
      skin: VOXY_DEFAULT_SKIN,
      dock: isDenseWall ? 'frame' : 'hud',
      hud_title: 'AGENT BUDDY',
      cursor_scale: targetCursorScale,
      font_scale: targetFontScale,
      adaptive_resolution: true,
      reference_height: 820,
    });
    overlayRef.current = overlay;
    return () => {
      overlay.destroy();
      overlayRef.current = null;
      activeAgentIdRef.current = null;
    };
  }, [isDenseWall, isActive, targetCursorScale, targetFontScale]);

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

    const rawX =
      typeof dispatch.focusX === 'number'
        ? dispatch.focusX
        : isDenseWall
          ? 0.68
          : 0.64;
    const rawY =
      typeof dispatch.focusY === 'number'
        ? dispatch.focusY
        : isDenseWall
          ? 0.54
          : 0.48;
    // Keep Voxy + its status pill strictly inside viewport bounds so edge targets never clip the pill
    const x = Math.max(0.18, Math.min(0.76, rawX));
    const y = Math.max(0.18, Math.min(0.80, rawY));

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
      dock: isDenseWall ? 'frame' : 'hud',
      hud_title: `${transportTag} · ${(dispatch.dccApp || 'DCC').toUpperCase()}`,
      metrics_text:
        typeof dispatch.progress === 'number'
          ? `${Math.round(dispatch.progress * 100)}%`
          : dispatch.status === 'done'
            ? 'VERIFIED'
            : 'LIVE',
      cursor_scale: targetCursorScale,
      font_scale: targetFontScale,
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
      verb: tileDensity >= 16 ? '' : compactVerb(dispatch.label, isDenseWall),
      thought: !isDenseWall ? dispatch.thought : undefined,
      progress:
        typeof dispatch.progress === 'number'
          ? dispatch.progress
          : dispatch.status === 'done'
            ? 1
            : undefined,
      mood,
      effect: !prefersReducedMotion && dispatch.status === 'running' ? 'pulse' : 'none',
      signal: {
        domain: dispatch.dccApp === 'browser' ? 'browser' : 'dcc',
        impression,
        modifier: dispatch.modifier,
        subd_level: dispatch.subdLevel,
        wireframe: dispatch.wireframe,
        badge: dispatch.toolKind === 'cua' ? 'CUA' : undefined,
      },
      ttl_ms: 15000,
    });
  }, [dispatch, compact, isDenseWall, tileDensity, targetCursorScale, targetFontScale, isActive]);

  if (!dispatch || suppressed) {
    return null;
  }

  const boundsStyle =
    contentBounds && contentBounds.width > 16 && contentBounds.height > 16
      ? {
          left: `${Math.round(contentBounds.left)}px`,
          top: `${Math.round(contentBounds.top)}px`,
          width: `${Math.round(contentBounds.width)}px`,
          height: `${Math.round(contentBounds.height)}px`,
        }
      : undefined;

  return (
    <div
      ref={hostRef}
      data-testid="viewport-buddy-overlay"
      data-buddy-engine="dcc-cua-swarm-overlay"
      data-buddy-status={dispatch.status}
      data-buddy-kind={dispatch.toolKind}
      data-buddy-role={dispatch.role}
      data-buddy-light-dom="true"
      style={boundsStyle}
      className={`pointer-events-none absolute z-20 overflow-hidden select-none ${
        boundsStyle ? '' : 'inset-0'
      }`}
    />
  );
}
