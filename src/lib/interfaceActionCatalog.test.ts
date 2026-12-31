import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { actionFields, ASSISTANT_ACTIONS } from './assistantActions';
import bridge from './cueMeshSurface.json';
import { MANAGE_SIDEBAR_INPUT_SCHEMA, SIDEBAR_OPERATIONS } from './personalSidebar/contract';
import {
  getCallableInterfaceActionIds,
  getInterfaceActionById,
  INTERFACE_ACTION_CATALOG,
  INTERFACE_ACTION_CATALOG_VERSION,
  resolveInterfaceActionCatalog,
  summarizeInterfaceActionCoverage,
} from './interfaceActionCatalog';

function extractMainWorkbenchActionCases(): string[] {
  const source = readFileSync(
    resolve(process.cwd(), 'src/windows/main/MainWorkbench.tsx'),
    'utf8',
  );
  const start = source.indexOf('switch (ev.action)');
  expect(start).toBeGreaterThan(-1);
  const end = source.indexOf('default:', start);
  expect(end).toBeGreaterThan(start);
  const block = source.slice(start, end);
  const matches = [...block.matchAll(/case\s+'([^']+)'\s*:/g)];
  return matches.map((match) => match[1]);
}

describe('interfaceActionCatalog', () => {
  it('only advertises compatible control_desktop_ui operations and request fields', () => {
    const catalog = resolveInterfaceActionCatalog({
      cuemeshOnline: true, isMobile: false, supportsRightPane: true,
      scopedSession: true, sidebarAvailable: true,
    });
    expect(catalog.length).toBeLessThanOrEqual(64);
    expect(bridge.actions.length).toBeLessThanOrEqual(24);
    expect(catalog.filter(entry => entry.currentlyAvailable).map(entry => entry.id)).toEqual(bridge.actions);
    const fields = (id: string) => catalog.find(entry => entry.id === id)?.inputs ?? [];
    expect(fields('open_file').map(field => field.name)).toEqual(['file_path', 'title']);
    expect(fields('open_artifact').map(field => field.name)).toEqual(['artifact_id', 'title']);
    expect(fields('open_session_tab').map(field => field.name)).toEqual(['session_id', 'title']);
    expect(fields('navigate_view')[0].enumValues).toEqual(bridge.views);
    expect(fields('switch_workspace_mode')[0].enumValues).toEqual(bridge.modes);
  });

  it('advertises scoped fields exactly and never exposes a local approval over the bridge', () => {
    const context = { cuemeshOnline: true, isMobile: false, supportsRightPane: true };
    const ready = { ...context, scopedSession: true, conversationSession: true, sidebarAvailable: true };
    const available = resolveInterfaceActionCatalog(ready);
    const targeted = resolveInterfaceActionCatalog({ ...ready, targetedDispatch: true });
    expect(targeted.filter(item => item.currentlyAvailable).length).toBeLessThanOrEqual(64);
    for (const id of ['inspect_conversation', 'set_conversation_display']) {
      expect(targeted.find(item => item.id === id)?.currentlyAvailable).toBe(true);
      expect(available.find(item => item.id === id)?.unavailableReason).toBe('targeted_dispatch_unavailable');
      expect(resolveInterfaceActionCatalog({ ...ready, conversationSession: false, targetedDispatch: true })
        .find(item => item.id === id)?.currentlyAvailable).toBe(false);
    }
    for (const id of [...ASSISTANT_ACTIONS, 'manage_sidebar', 'compose_home_art', 'inspect_diagram']) {
      expect(targeted.find(item => item.id === id)?.currentlyAvailable).toBe(true);
    }
    expect(targeted.find(item => item.id === 'navigate_view')?.inputs[0].enumValues)
      .toContain('collaboration');
    for (const id of ASSISTANT_ACTIONS) {
      const entry = available.find(item => item.id === id);
      expect(entry?.callable).toBe(true);
      expect(entry?.currentlyAvailable).toBe(false);
      expect(entry?.unavailableReason).toBe('targeted_dispatch_unavailable');
      expect(entry?.inputs.map(field => field.name)).toEqual(actionFields[id]);
    }
    const management = available.find(item => item.id === 'manage_sidebar');
    expect(management?.currentlyAvailable).toBe(false);
    expect(management?.unavailableReason).toBe('targeted_dispatch_unavailable');
    expect(available.find(item => item.id === 'inspect_diagram')?.unavailableReason).toBe('bridge_action_unavailable');
    expect(management?.permission).toBe('user_confirmation');
    expect(management?.inputSchema).toEqual(MANAGE_SIDEBAR_INPUT_SCHEMA);
    expect(management?.inputs[0]?.enumValues).toEqual(SIDEBAR_OPERATIONS);
    expect(management?.inputs.map(input => input.name)).not.toContain('approve');
    for (const restricted of [context, { ...ready, isMobile: true }, { ...ready, cuemeshOnline: false }]) {
      for (const entry of resolveInterfaceActionCatalog(restricted)) {
        if (entry.id in actionFields || ['manage_sidebar', 'compose_home_art'].includes(entry.id)) expect(entry.currentlyAvailable).toBe(false);
      }
    }
    expect(resolveInterfaceActionCatalog({ ...ready, sidebarAvailable: false })
      .find(item => item.id === 'manage_sidebar')?.unavailableReason).toBe('profile_unavailable');
  });

  it('publishes a versioned catalog with unique ids and explicit exclusion reasons', () => {
    expect(INTERFACE_ACTION_CATALOG_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    const ids = INTERFACE_ACTION_CATALOG.map((entry) => entry.id);
    expect(new Set(ids).size).toBe(ids.length);

    for (const entry of INTERFACE_ACTION_CATALOG) {
      expect(entry.surface).toBeTruthy();
      expect(entry.permission).toBeTruthy();
      expect(entry.returns.trim().length).toBeGreaterThan(0);
      expect(entry.summary.trim().length).toBeGreaterThan(0);
      if (!entry.callable) {
        expect(entry.exclusionReason?.trim().length ?? 0).toBeGreaterThan(0);
      }
      for (const input of entry.inputs) {
        expect(input.name.trim().length).toBeGreaterThan(0);
        expect(input.description.trim().length).toBeGreaterThan(0);
        if (input.type === 'enum') {
          expect(input.enumValues && input.enumValues.length > 0).toBe(true);
        }
      }
    }
  });

  it('stays strictly in sync with MainWorkbench switch(ev.action) handlers (no drift)', () => {
    const handledCases = new Set(extractMainWorkbenchActionCases());
    const catalogIds = new Set(INTERFACE_ACTION_CATALOG.map((entry) => entry.id));

    for (const actionId of handledCases) {
      expect(
        catalogIds.has(actionId),
        `MainWorkbench handles "${actionId}" but it is missing from INTERFACE_ACTION_CATALOG`,
      ).toBe(true);
    }

    for (const callableId of getCallableInterfaceActionIds()) {
      expect(
        handledCases.has(callableId),
        `Catalog exposes callable action "${callableId}" without a MainWorkbench handler`,
      ).toBe(true);
    }
  });

  it('defines typed inputs for appearance and panel collapse actions', () => {
    const setAppearance = getInterfaceActionById('set_appearance');
    expect(setAppearance?.callable).toBe(true);
    expect(setAppearance?.inputs).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          name: 'theme',
          type: 'enum',
          required: true,
          enumValues: ['light', 'dark', 'system'],
        }),
      ]),
    );

    const collapsePanels = getInterfaceActionById('collapse_side_panels');
    expect(collapsePanels?.callable).toBe(true);
    expect(collapsePanels?.inputs.map((i) => i.name)).toEqual(['left', 'right']);

    const closeTab = getInterfaceActionById('close_tab');
    expect(closeTab?.callable).toBe(false);
    expect(closeTab?.exclusionReason).toMatch(/destructive/i);
  });

  it('computes runtime availability for disconnected clients and unsupported views', () => {
    const offline = resolveInterfaceActionCatalog({
      cuemeshOnline: false,
      isMobile: false,
      supportsRightPane: true,
    });
    const refreshOffline = offline.find((item) => item.id === 'refresh_feed');
    expect(refreshOffline?.currentlyAvailable).toBe(false);
    expect(refreshOffline?.unavailableReason).toBe('client_disconnected');

    const settingsView = resolveInterfaceActionCatalog({
      cuemeshOnline: true,
      isMobile: false,
      supportsRightPane: false,
    });
    const openReport = settingsView.find((item) => item.id === 'open_report');
    expect(openReport?.currentlyAvailable).toBe(false);
    expect(openReport?.unavailableReason).toBe('right_pane_not_supported_in_view');
    const toggleRight = settingsView.find((item) => item.id === 'toggle_right_pane');
    expect(toggleRight?.currentlyAvailable).toBe(true);
  });

  it('derives complete coverage summary and enforces unavailable/excluded invariants for every action', () => {
    const summary = summarizeInterfaceActionCoverage();
    expect(summary.catalogVersion).toBe(INTERFACE_ACTION_CATALOG_VERSION);
    expect(summary.totalActions).toBe(INTERFACE_ACTION_CATALOG.length);
    expect(summary.callableCount + summary.excludedCount).toBe(summary.totalActions);
    expect(summary.bridgeAdvertisedCount + summary.targetedOnlyCount).toBe(summary.callableCount);
    expect(summary.excludedIds).toEqual(
      INTERFACE_ACTION_CATALOG.filter((entry) => !entry.callable).map((entry) => entry.id),
    );

    const fullContext = resolveInterfaceActionCatalog({
      cuemeshOnline: true,
      isMobile: false,
      supportsRightPane: true,
      scopedSession: true,
      conversationSession: true,
      sidebarAvailable: true,
      targetedDispatch: true,
    });
    for (const entry of fullContext) {
      if (entry.callable) {
        expect(entry.currentlyAvailable, `callable action ${entry.id} must be reachable`).toBe(true);
      } else {
        expect(entry.currentlyAvailable, `excluded action ${entry.id} must never be callable`).toBe(false);
        expect(entry.unavailableReason).toBe(entry.exclusionReason);
      }
    }

    const offline = resolveInterfaceActionCatalog({
      cuemeshOnline: false,
      isMobile: false,
      supportsRightPane: true,
      scopedSession: true,
      sidebarAvailable: true,
      targetedDispatch: true,
    });
    for (const entry of offline) {
      expect(entry.currentlyAvailable).toBe(false);
      expect(entry.unavailableReason).toBe(entry.callable ? 'client_disconnected' : entry.exclusionReason);
    }

    const mobile = resolveInterfaceActionCatalog({
      cuemeshOnline: true,
      isMobile: true,
      supportsRightPane: false,
      scopedSession: true,
      sidebarAvailable: true,
      targetedDispatch: true,
    });
    for (const entry of mobile.filter((item) => item.callable && item.availability === 'desktop_only')) {
      expect(entry.currentlyAvailable).toBe(false);
      expect(entry.unavailableReason).toBe('mobile_layout');
    }
  });
});
