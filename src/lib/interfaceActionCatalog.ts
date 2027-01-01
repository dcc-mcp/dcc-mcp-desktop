/**
 * Shared, versioned catalog of DCC Buddy desktop interface actions.
 *
 * Single source of truth for:
 * - User-facing commands inventoried by UI surface
 * - Which actions are callable by the assistant over the Surface Bridge
 * - Typed input parameter descriptors, availability, and permission boundaries
 * - Explicit reasons for excluded / non-callable actions
 */

import type { RailViewId } from '../types/workbench';
import bridge from './cueMeshSurface.json';
import { actionFields, ASSISTANT_ACTIONS, isAssistantAction, libraryKinds, type AssistantAction } from './assistantActions';
import { MANAGE_SIDEBAR_INPUT_SCHEMA, SIDEBAR_OPERATIONS } from './personalSidebar/contract';

import { HOME_ART_SCHEMA, layouts, palettes, scenes } from './homeArt';
import { conversationDisplayModes } from '../types/ecosystem';
import { isConversationAction } from './conversationDisplay';

export const INTERFACE_ACTION_CATALOG_VERSION = '1.4.0';

const views = [
  'home', 'work', 'feed', 'memory', 'agents', 'files', 'automations', 'assay', 'plugins', 'settings',
] as const satisfies readonly RailViewId[];

export function isRailView(value: unknown): value is RailViewId {
  return views.some(view => view === value);
}

export type InterfaceActionSurface =
  | 'chat'
  | 'sidebar'
  | 'right_pane'
  | 'settings'
  | 'feed'
  | 'workspace'
  | 'collaboration'
  | 'library'
  | 'updates'
  | 'dcc'
  | 'overlay';

export type InterfaceActionKind = 'read' | 'write' | 'event';

export type InterfaceActionAvailability =
  | 'available'
  | 'desktop_only'
  | 'connected_only'
  | 'excluded';

export type InterfaceActionPermission =
  | 'none'
  | 'surface_bridge'
  | 'user_confirmation'
  | 'local_window';

export interface InterfaceActionInputSpec {
  name: string;
  type: 'string' | 'boolean' | 'number' | 'enum' | 'array' | 'object';
  required: boolean;
  enumValues?: readonly string[];
  description: string;
}

export interface InterfaceActionDefinition {
  id: string;
  surface: InterfaceActionSurface;
  kind: InterfaceActionKind;
  /** Desktop implements a handler. Invocation also requires currentlyAvailable. */
  callable: boolean;
  availability: InterfaceActionAvailability;
  permission: InterfaceActionPermission;
  inputs: readonly InterfaceActionInputSpec[];
  inputSchema?: Readonly<Record<string, unknown>>;
  returns: string;
  summary: string;
  /** Required whenever `callable` is false. */
  exclusionReason?: string;
}

export interface InterfaceActionRuntimeContext {
  cuemeshOnline: boolean;
  isMobile: boolean;
  supportsRightPane: boolean;
  activeCall?: boolean;
  scopedSession?: boolean;
  conversationSession?: boolean;
  sidebarAvailable?: boolean;
  targetedDispatch?: boolean;
}

export interface ResolvedInterfaceActionEntry extends InterfaceActionDefinition {
  currentlyAvailable: boolean;
  unavailableReason?: string;
}

const descriptions: Record<AssistantAction, [string, string]> = {
  get_collaboration_state: ['Read the selected project, connected sources and counts.', 'Scoped counts and freshness.'],
  list_collaboration_items: ['List inbox, task or review items.', 'Bounded page with stable references and freshness.'],
  open_collaboration_item: ['Open a current authorized item by reference.', 'Selected item, view and tab.'],
  query_library: ['Find project outputs across the Library.', 'Deduplicated results, source, time and origin availability.'],
  open_library_item: ['Recheck access and open an output or its conversation.', 'Result reference, target or explicit failure.'],
};

function assistantInput(action: AssistantAction, name: string): InterfaceActionInputSpec {
  const field = { name, required: name === 'id' };
  switch (name) {
    case 'kind': return { ...field, type: 'enum', description: 'Filter by item type.',
      enumValues: action === 'query_library' ? libraryKinds : ['inbox', 'task', 'review'] };
    case 'target': return { ...field, type: 'enum', enumValues: ['preview', 'origin'], description: 'Defaults to preview.' };
    case 'limit': return { ...field, type: 'number', description: 'Page size from 1 through 100, default 20.' };
    case 'offset': return { ...field, type: 'number', description: 'Nonnegative integer offset.' };
    case 'from': return { ...field, type: 'string', description: 'Inclusive ISO 8601 start time.' };
    case 'to': return { ...field, type: 'string', description: 'Exclusive ISO 8601 end time.' };
    case 'id': return { ...field, type: 'string', description: 'Authorized reference from a current result page.' };
    default: return { ...field, type: 'string', description: `Filter by ${name} in the active account.` };
  }
}

export const INTERFACE_ACTION_CATALOG: readonly InterfaceActionDefinition[] = [
  ...ASSISTANT_ACTIONS.map((id): InterfaceActionDefinition => ({
    id, surface: id.includes('library') ? 'library' : 'collaboration',
    kind: id.startsWith('open_') ? 'write' : 'read',
    callable: true, availability: 'desktop_only', permission: 'surface_bridge',
    inputs: actionFields[id].map(name => assistantInput(id, name)),
    summary: descriptions[id][0], returns: descriptions[id][1],
  })),
  {
    id: 'compose_home_art', surface: 'chat', kind: 'write', callable: true,
    availability: 'desktop_only', permission: 'surface_bridge',
    inputs: [
      { name: 'operation', type: 'enum', required: true, enumValues: ['inspect', 'compose'], description: 'Inspect the local occasion before composing.' },
      { name: 'date', type: 'string', required: false, description: 'Local civil date from inspect.' },
      { name: 'scene', type: 'enum', required: false, enumValues: scenes, description: 'Keep the scene from inspect.' },
      { name: 'palette', type: 'enum', required: false, enumValues: palettes, description: 'Illustration palette.' },
      { name: 'layout', type: 'enum', required: false, enumValues: layouts, description: 'Drawing layout.' },
      { name: 'accents', type: 'array', required: false, description: 'One to three different built-in motifs.' },
    ],
    inputSchema: HOME_ART_SCHEMA,
    returns: 'Current date and design, or an explicit refusal.',
    summary: 'Arrange the local New Chat illustration for today in the current desktop window.',
  },
  {
    id: 'manage_sidebar', surface: 'sidebar', kind: 'write', callable: true,
    availability: 'desktop_only', permission: 'user_confirmation',
    inputs: [
      { name: 'operation', type: 'enum', required: true, enumValues: SIDEBAR_OPERATIONS, description: 'Operation to review or request.' },
      { name: 'scope', type: 'enum', required: false, enumValues: ['profile', 'project'], description: 'Defaults to this profile.' },
      { name: 'manifest', type: 'object', required: false, description: 'Versioned manifest for validate, preview or install.' },
      { name: 'id', type: 'string', required: false, description: 'Contribution to reorder, disable or remove.' },
      { name: 'order', type: 'number', required: false, description: 'New position for reorder.' },
    ],
    inputSchema: MANAGE_SIDEBAR_INPUT_SCHEMA,
    returns: 'Effective sidebar or a review request. A proposal does not authorize a change.',
    summary: 'Inspect personal tabs and propose scoped changes for local approval.',
  },
  {
    id: 'inspect_conversation', surface: 'chat', kind: 'read', callable: true,
    availability: 'desktop_only', permission: 'surface_bridge', inputs: [],
    returns: 'Display, persistence, mounted activity counts and the local full access status. No transcript.',
    summary: 'Inspect execution activity and permission blockers in the active conversation.',
  },
  {
    id: 'set_conversation_display', surface: 'chat', kind: 'write', callable: true,
    availability: 'desktop_only', permission: 'surface_bridge',
    inputs: [
      { name: 'display', type: 'enum', required: true, enumValues: conversationDisplayModes, description: 'Public execution activity.' },
      { name: 'expected_display', type: 'enum', required: true, enumValues: conversationDisplayModes,
        description: 'The display returned by inspect_conversation.' },
    ],
    returns: 'Saved display, mounted activity counts and permission status, or an explicit failure.',
    summary: 'Change how execution activity is shown. Does not change permissions.',
  },
  {
    id: 'inspect_diagram', surface: 'workspace', kind: 'read', callable: true,
    availability: 'desktop_only', permission: 'surface_bridge',
    inputs: [{ name: 'surface', type: 'enum', required: true, enumValues: ['chat', 'report'], description: 'Latest chat turn or current report.' }],
    returns: 'Rendered, pending, unsupported, parse error or unavailable. No diagram source.',
    summary: 'Verify a mounted Mermaid diagram against the active theme.',
  },
  {
    id: 'open_url',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'url', type: 'string', required: true, description: 'HTTP/HTTPS URL to open in a browser tab.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened browser tab identifier and right pane visibility state.',
    summary: 'Open a web URL in the right split pane.',
  },
  {
    id: 'open_file',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'file_path', type: 'string', required: true, description: 'Workspace-readable file path.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened file tab state.',
    summary: 'Open a file preview in the right split pane.',
  },
  {
    id: 'open_report',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'markdown', type: 'string', required: true, description: 'Markdown report content.' },
      { name: 'title', type: 'string', required: false, description: 'Optional report tab title.' },
    ],
    returns: 'Opened report tab state; opening alone does not verify diagram rendering.',
    summary: 'Open a Markdown report tab in the right split pane.',
  },
  {
    id: 'open_artifact',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'artifact_id', type: 'string', required: false, description: 'Optional artifact identifier.' },
      { name: 'title', type: 'string', required: false, description: 'Optional tab title.' },
    ],
    returns: 'Opened artifact tab state.',
    summary: 'Open an artifact preview tab in the right split pane.',
  },
  {
    id: 'open_session_tab',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'session_id', type: 'string', required: true, description: 'Target session identifier.' },
      { name: 'title', type: 'string', required: false, description: 'Display label for the right pane tab.' },
    ],
    returns: 'Deduplicated subagent session split tab state.',
    summary: 'Open or update a subagent session tab in the right split pane.',
  },
  {
    id: 'navigate_view',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'view', type: 'enum', required: true, enumValues: bridge.views, description: 'Activity rail view. Use files for Library.' },
    ],
    returns: 'Active rail view identifier.',
    summary: 'Navigate the main activity rail to a view.',
  },
  {
    id: 'toggle_right_pane',
    surface: 'right_pane',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'open', type: 'boolean', required: false, description: 'Explicit desired open state; toggles when omitted.' },
    ],
    returns: 'Verified rightPaneCollapsed state.',
    summary: 'Show, hide, or toggle the right split pane.',
  },
  {
    id: 'toggle_sidebar',
    surface: 'sidebar',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'open', type: 'boolean', required: false, description: 'Explicit desired open state; toggles when omitted.' },
    ],
    returns: 'Verified sidebarCollapsed state.',
    summary: 'Show, hide, or toggle the left sidebar.',
  },
  {
    id: 'collapse_side_panels',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'left', type: 'boolean', required: false, description: 'Collapse left sidebar when true (default true).' },
      { name: 'right', type: 'boolean', required: false, description: 'Collapse right split pane when true (default true).' },
    ],
    returns: 'Verified left/right collapsed states, partial failure indicator, tab preservation, and live call preservation.',
    summary: 'Idempotently collapse side panels without closing tabs or interrupting an active call.',
  },
  {
    id: 'get_appearance',
    surface: 'settings',
    kind: 'read',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [],
    returns: 'Saved theme preference (light | dark | system), effective theme (light | dark), and source.',
    summary: 'Read the current appearance preference and effective theme.',
  },
  {
    id: 'set_appearance',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      {
        name: 'theme',
        type: 'enum',
        required: true,
        enumValues: ['light', 'dark', 'system'],
        description: 'Desired appearance preference.',
      },
    ],
    returns: 'Saved theme preference and effective theme after application and persistence.',
    summary: 'Set and persist light, dark, or system appearance preference.',
  },
  {
    id: 'switch_workspace_mode',
    surface: 'workspace',
    kind: 'write',
    callable: true,
    availability: 'available',
    permission: 'surface_bridge',
    inputs: [
      { name: 'mode', type: 'enum', required: true, enumValues: bridge.modes, description: 'Target mode. Both legacy bot modes select Studio.' },
    ],
    returns: 'Active workspaceMode identifier.',
    summary: 'Switch between supported workspace modes.',
  },
  {
    id: 'refresh_feed',
    surface: 'feed',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'query', type: 'string', required: false, description: 'Optional topic prompt for feed refresh.' },
    ],
    returns: 'Feed refresh request status.',
    summary: 'Refresh the curated feed with an optional prompt.',
  },
  {
    id: 'install_plugin',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [{ name: 'plugin_id', type: 'string', required: true, description: 'Plugin identifier from the current catalog.' }],
    returns: 'Accepted receipt followed by a final installation result and refreshed plugin state.',
    summary: 'Install a plugin from the current local or CueMesh plugin catalog.',
  },
  {
    id: 'uninstall_plugin',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [{ name: 'plugin_id', type: 'string', required: true, description: 'Installed plugin identifier.' }],
    returns: 'Accepted receipt followed by a final uninstall result and refreshed plugin state.',
    summary: 'Uninstall a plugin from the current desktop plugin catalog.',
  },
  {
    id: 'toggle_plugin',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'plugin_id', type: 'string', required: true, description: 'Plugin identifier.' },
      { name: 'enabled', type: 'boolean', required: true, description: 'Desired plugin enabled state.' },
      { name: 'bound_agent_ids', type: 'array', required: false, description: 'Optional Agent IDs allowed to use the plugin.' },
    ],
    returns: 'Accepted receipt followed by a final enablement result and refreshed plugin state.',
    summary: 'Enable or disable a plugin and optionally update its Agent bindings.',
  },
  {
    id: 'configure_plugin',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'plugin_id', type: 'string', required: true, description: 'Plugin identifier.' },
      { name: 'endpoint', type: 'string', required: false, description: 'HTTP(S) endpoint. Secret values are excluded from this action.' },
      { name: 'bound_agent_ids', type: 'array', required: false, description: 'Optional Agent bindings.' },
    ],
    returns: 'Accepted receipt followed by a final configuration result and refreshed plugin state.',
    summary: 'Configure a plugin endpoint and Agent bindings without transmitting secrets.',
  },
  {
    id: 'save_automation',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'name', type: 'string', required: true, description: 'Automation name.' },
      { name: 'prompt', type: 'string', required: true, description: 'Prompt to run.' },
      { name: 'schedule_expr', type: 'string', required: true, description: 'Cron or supported schedule expression.' },
      { name: 'agent_id', type: 'string', required: false, description: 'Target Agent. Defaults to the active Agent.' },
    ],
    returns: 'Accepted receipt followed by a final schedule result and refreshed automation state.',
    summary: 'Create or update a CueMesh-backed automation job.',
  },
  {
    id: 'update_agent',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'agent_id', type: 'string', required: true, description: 'Agent identifier.' },
      { name: 'name', type: 'string', required: false, description: 'Display name.' },
      { name: 'avatar', type: 'string', required: false, description: 'Approved avatar identifier.' },
      { name: 'description', type: 'string', required: false, description: 'Agent description.' },
      { name: 'instructions', type: 'string', required: false, description: 'Agent instructions.' },
      { name: 'model', type: 'string', required: false, description: 'Default model identifier.' },
    ],
    returns: 'Accepted receipt followed by a final Agent profile readback.',
    summary: 'Update an Agent profile and optional default model.',
  },
  {
    id: 'set_agent_model',
    surface: 'settings',
    kind: 'write',
    callable: true,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'agent_id', type: 'string', required: true, description: 'Agent identifier.' },
      { name: 'model', type: 'string', required: true, description: 'Default model identifier.' },
    ],
    returns: 'Accepted receipt followed by a final Agent model readback.',
    summary: 'Set an Agent default model and confirm the updated profile.',
  },
  {
    id: 'schedules_updated',
    surface: 'workspace',
    kind: 'event',
    callable: false,
    availability: 'connected_only',
    permission: 'surface_bridge',
    inputs: [
      { name: 'op', type: 'string', required: false, description: 'Schedule mutation type.' },
      { name: 'schedule', type: 'object', required: false, description: 'Schedule metadata payload.' },
    ],
    returns: 'Refreshed local automation list.',
    summary: 'Daemon push event notifying the desktop that schedules changed.',
    exclusionReason: 'Inbound daemon notification event; not an assistant-callable command.',
  },
  {
    id: 'propose_ecosystem_update',
    surface: 'updates',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'user_confirmation',
    inputs: [
      { name: 'components', type: 'array', required: true, description: 'Candidate ecosystem component updates.' },
      { name: 'summary', type: 'string', required: false, description: 'Update summary text.' },
    ],
    returns: 'Proactive update notice displayed for explicit user review.',
    summary: 'Display an update proposal notice in the desktop corner.',
    exclusionReason: 'Software updates require explicit user confirmation and local updater state.',
  },
  {
    id: 'propose_dcc_setup',
    surface: 'dcc',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'user_confirmation',
    inputs: [
      { name: 'dcc', type: 'string', required: true, description: 'DCC identifier.' },
      { name: 'autoOpen', type: 'boolean', required: false, description: 'Whether to open the setup drawer immediately.' },
    ],
    returns: 'Setup notice or drawer display.',
    summary: 'Surface a detected DCC setup suggestion to the user.',
    exclusionReason: 'Host setup and installation flows require local user confirmation.',
  },
  {
    id: 'open_update_corner',
    surface: 'updates',
    kind: 'event',
    callable: false,
    availability: 'desktop_only',
    permission: 'local_window',
    inputs: [],
    returns: 'Update modal or updates settings view opened.',
    summary: 'Focus the desktop update modal or settings tab.',
    exclusionReason: 'Local updater presentation only; not exposed as an assistant control action.',
  },
  {
    id: 'cua_settings_navigation',
    surface: 'settings',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'local_window',
    inputs: [
      { name: 'tab', type: 'enum', required: true, enumValues: ['general', 'appearance', 'language', 'window', 'automations', 'computer'], description: 'Settings tab identifier.' },
      { name: 'revision', type: 'string', required: true, description: 'Optimistic revision token.' },
    ],
    returns: 'Ticket-verified navigation snapshot.',
    summary: 'Native-pipe ticket-gated settings navigation for DCC-CUA.',
    exclusionReason: 'Requires one-shot local native pipe ticket bound to PID/HWND and cannot be called over the remote Surface Bridge.',
  },
  {
    id: 'close_tab',
    surface: 'right_pane',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'user_confirmation',
    inputs: [
      { name: 'tabId', type: 'string', required: true, description: 'Identifier of the tab to close.' },
    ],
    returns: 'Updated open tab list.',
    summary: 'Close a user tab in the right split pane.',
    exclusionReason: 'Closing user tabs is destructive to workspace context; panel collapse preserves open tabs instead.',
  },
  {
    id: 'interrupt_live_call',
    surface: 'overlay',
    kind: 'write',
    callable: false,
    availability: 'excluded',
    permission: 'user_confirmation',
    inputs: [],
    returns: 'Call termination state.',
    summary: 'End an active voice/live call.',
    exclusionReason: 'Layout and interface actions must never interrupt an active call without explicit user action.',
  },
];

export function getCallableInterfaceActionIds(): string[] {
  return INTERFACE_ACTION_CATALOG.filter((entry) => entry.callable).map((entry) => entry.id);
}

export function getInterfaceActionById(id: string): InterfaceActionDefinition | undefined {
  return INTERFACE_ACTION_CATALOG.find((entry) => entry.id === id);
}

export interface InterfaceActionCoverageSummary {
  catalogVersion: string;
  totalActions: number;
  callableCount: number;
  excludedCount: number;
  bySurface: Record<string, { callable: number; excluded: number }>;
  byPermission: Record<string, number>;
  bridgeAdvertisedCount: number;
  targetedOnlyCount: number;
  excludedIds: string[];
}

/**
 * Derive a structured coverage summary directly from the live catalog
 * so tests and CI reports never drift against a hardcoded action list.
 */
export function summarizeInterfaceActionCoverage(): InterfaceActionCoverageSummary {
  const bySurface: Record<string, { callable: number; excluded: number }> = {};
  const byPermission: Record<string, number> = {};
  let callableCount = 0;
  let excludedCount = 0;
  let bridgeAdvertisedCount = 0;
  let targetedOnlyCount = 0;
  const excludedIds: string[] = [];

  for (const entry of INTERFACE_ACTION_CATALOG) {
    bySurface[entry.surface] ??= { callable: 0, excluded: 0 };
    byPermission[entry.permission] = (byPermission[entry.permission] ?? 0) + 1;
    if (entry.callable) {
      callableCount += 1;
      bySurface[entry.surface].callable += 1;
      if (bridge.actions.includes(entry.id)) {
        bridgeAdvertisedCount += 1;
      } else {
        targetedOnlyCount += 1;
      }
    } else {
      excludedCount += 1;
      bySurface[entry.surface].excluded += 1;
      excludedIds.push(entry.id);
    }
  }

  return {
    catalogVersion: INTERFACE_ACTION_CATALOG_VERSION,
    totalActions: INTERFACE_ACTION_CATALOG.length,
    callableCount,
    excludedCount,
    bySurface,
    byPermission,
    bridgeAdvertisedCount,
    targetedOnlyCount,
    excludedIds,
  };
}

export function resolveInterfaceActionCatalog(
  context: InterfaceActionRuntimeContext,
): ResolvedInterfaceActionEntry[] {
  return INTERFACE_ACTION_CATALOG.map((entry) => {
    if (!entry.callable) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: entry.exclusionReason ?? 'not_callable',
      };
    }
    if (!context.cuemeshOnline) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'client_disconnected',
      };
    }
    if (entry.availability === 'desktop_only' && context.isMobile) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'mobile_layout',
      };
    }
    const conversation = isConversationAction(entry.id);
    const scoped = conversation || isAssistantAction(entry.id) || entry.id === 'manage_sidebar' || entry.id === 'compose_home_art';
    if (scoped && !(conversation ? context.conversationSession : context.scopedSession)) {
      return { ...entry, currentlyAvailable: false, unavailableReason: 'no_active_session' };
    }
    if (entry.id === 'manage_sidebar' && !context.sidebarAvailable) {
      return { ...entry, currentlyAvailable: false, unavailableReason: 'profile_unavailable' };
    }
    // The linked service publishes the full catalog, but dispatches a fixed subset.
    // An automation tool with the same name may accept a different scope and schema.
    if (!bridge.actions.includes(entry.id) && !context.targetedDispatch) {
      return { ...entry, currentlyAvailable: false, unavailableReason:
        scoped ? 'targeted_dispatch_unavailable' : 'bridge_action_unavailable' };
    }
    if (context.targetedDispatch && entry.id === 'navigate_view') {
      return {
        ...entry, currentlyAvailable: true,
        inputs: entry.inputs.map(input => input.name === 'view'
          ? { ...input, enumValues: [...bridge.views, 'work', 'collaboration', 'trackers', 'inbox', 'library'] }
          : input),
      };
    }
    if (
      entry.surface === 'right_pane' &&
      !context.isMobile &&
      !context.supportsRightPane &&
      entry.id !== 'toggle_right_pane'
    ) {
      return {
        ...entry,
        currentlyAvailable: false,
        unavailableReason: 'right_pane_not_supported_in_view',
      };
    }
    return {
      ...entry,
      currentlyAvailable: true,
    };
  });
}
