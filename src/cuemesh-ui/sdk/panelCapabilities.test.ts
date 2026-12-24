import fs from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import {
  describePanelCapabilityScope,
  evaluatePanelToolCall,
} from './panelCapabilities';
import { defaultCueMeshClient } from './client';
import { useCueKitStore } from '../store/useCueKitStore';

describe('Sandboxed extension panel capability authorization (#91)', () => {
  it('allows explicitly granted tools and rejects tools outside the granted set', () => {
    const panel = {
      app_id: 'app_telemetry',
      allowed_tools: ['inspect_live_telemetry', 'read_scene_stats'],
    };

    expect(evaluatePanelToolCall(panel, 'inspect_live_telemetry')).toEqual({ allowed: true });
    expect(evaluatePanelToolCall(panel, 'read_scene_stats')).toEqual({ allowed: true });

    const denied = evaluatePanelToolCall(panel, 'delete_scene_objects');
    expect(denied.allowed).toBe(false);
    if (!denied.allowed) {
      expect(denied.reason).toBe('tool_not_granted');
      expect(denied.message).toContain('delete_scene_objects');
    }
  });

  it('fails closed when a panel declares no capabilities or uses wildcards', () => {
    const undeclared = evaluatePanelToolCall({ app_id: 'app_bare' }, 'inspect_live_telemetry');
    expect(undeclared.allowed).toBe(false);
    if (!undeclared.allowed) {
      expect(undeclared.reason).toBe('no_capabilities_declared');
    }

    const empty = evaluatePanelToolCall(
      { app_id: 'app_empty', allowed_tools: [] },
      'inspect_live_telemetry',
    );
    expect(empty.allowed).toBe(false);
    if (!empty.allowed) {
      expect(empty.reason).toBe('no_capabilities_declared');
    }

    const wildcardPanel = evaluatePanelToolCall(
      { app_id: 'app_wild', allowed_tools: ['*'] },
      'inspect_live_telemetry',
    );
    expect(wildcardPanel.allowed).toBe(false);
    if (!wildcardPanel.allowed) {
      expect(wildcardPanel.reason).toBe('no_capabilities_declared');
    }

    const wildcardRequest = evaluatePanelToolCall(
      { app_id: 'app_ok', allowed_tools: ['inspect_live_telemetry'] },
      '*',
    );
    expect(wildcardRequest.allowed).toBe(false);
    if (!wildcardRequest.allowed) {
      expect(wildcardRequest.reason).toBe('invalid_tool_name');
    }
  });

  it('blocks read-only panels from invoking any tool even if allowed_tools is populated', () => {
    const panel = {
      app_id: 'app_proposal_preview',
      read_only: true,
      allowed_tools: ['preview_proposal'],
    };
    const verdict = evaluatePanelToolCall(panel, 'preview_proposal');
    expect(verdict.allowed).toBe(false);
    if (!verdict.allowed) {
      expect(verdict.reason).toBe('read_only_panel');
    }
    expect(describePanelCapabilityScope(panel)).toBe('Read-only');
  });

  it('enforces capability checks inside useCueKitStore.callMcpAppTool before contacting CueMesh', async () => {
    const spy = vi
      .spyOn(defaultCueMeshClient, 'callMcpAppTool')
      .mockResolvedValue({ ok: true });

    useCueKitStore.setState({
      endpointStatus: {
        status: 'ok',
        address: 'http://127.0.0.1:7474',
        pid: 1234,
        mode: 'local',
        token_required: false,
        source: 'default-port',
      },
      operationError: null,
    });

    try {
      // Allowed tool reaches CueMesh client
      const ok = await useCueKitStore.getState().callMcpAppTool(
        'sess_1',
        'app_telemetry',
        'inspect_live_telemetry',
        { detail: true },
        { app_id: 'app_telemetry', allowed_tools: ['inspect_live_telemetry'] },
      );
      expect(ok).toEqual({ ok: true });
      expect(spy).toHaveBeenCalledTimes(1);

      // Denied tool is rejected without calling CueMesh
      await expect(
        useCueKitStore.getState().callMcpAppTool(
          'sess_1',
          'app_telemetry',
          'maya__delete_all',
          {},
          { app_id: 'app_telemetry', allowed_tools: ['inspect_live_telemetry'] },
        ),
      ).rejects.toThrow(/outside the capabilities granted/);
      expect(spy).toHaveBeenCalledTimes(1);
      expect(useCueKitStore.getState().operationError).toContain('maya__delete_all');

      // Undeclared panel is rejected without calling CueMesh
      await expect(
        useCueKitStore.getState().callMcpAppTool(
          'sess_1',
          'app_undeclared',
          'inspect_live_telemetry',
          {},
        ),
      ).rejects.toThrow(/no declared capability grant/);
      expect(spy).toHaveBeenCalledTimes(1);
    } finally {
      spy.mockRestore();
    }
  });

  it('loads heavy extension panels lazily on demand in RightMultiTabPane and DesktopApp', () => {
    const rightPanePath = path.resolve(
      import.meta.dirname,
      '../../windows/main/RightMultiTabPane.tsx',
    );
    const rightPaneSrc = fs.readFileSync(rightPanePath, 'utf8');
    for (const surface of [
      'MagpieArtifactSurface',
      'StandardBrowserSurface',
      'RightMarkdownEditorSurface',
      'ScreenWorkspace',
      'SubagentSessionSplitSurface',
      'MediaPreviewStage',
    ]) {
      expect(rightPaneSrc).not.toMatch(
        new RegExp(`^import\\s+(?:\\{[^}]*\\b${surface}\\b[^}]*\\}|${surface}\\b|\\*\\s+as\\s+${surface}\\b)[^;]*\\bfrom\\b`, 'm'),
      );
      expect(rightPaneSrc).toMatch(
        new RegExp(`const\\s+Lazy${surface}\\s*=\\s*lazy\\(\\s*\\(\\)\\s*=>[^;]*?\\b${surface}\\b`),
      );
    }

    const desktopAppPath = path.resolve(import.meta.dirname, '../../windows/main/DesktopApp.tsx');
    const desktopAppSrc = fs.readFileSync(desktopAppPath, 'utf8');
    expect(desktopAppSrc).not.toMatch(/^import\s+GatewayCenter\s+from\s+['"]\.\/GatewayCenterPrototype['"]/m);
    expect(desktopAppSrc).toMatch(/lazy\(\(\)\s*=>\s*import\(['"]\.\/GatewayCenterPrototype['"]\)\)/);
  });
});
