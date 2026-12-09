/**
 * Pure utilities for DCC-MCP Desktop built-in sidebar browser ambient context,
 * URL redaction, and structured fail-closed tab mentions (`dcc-sidebar-tab://v1`).
 *
 * Design principles (synthesized from Antigravity & Codex Desktop in-app browsers):
 * 1. Never leak URL credentials, query parameters, or fragments into passive ambient context.
 * 2. Explicitly tag ambient state as `source="ambient-ui-state"` so agents do not treat an open
 *    sidebar tab as an implicit user instruction.
 * 3. Provide fail-closed structured tab mentions carrying `tabId`, `origin`, and `path` so agents
 *    can pass `expected_url` to `sidebar_browser_get_tab_context` / `sidebar_browser_*` tools.
 */

export interface SanitizedSidebarUrl {
  sanitizedUrl: string;
  origin: string;
  path: string;
  redactedQuery: boolean;
  redactedFragment: boolean;
}

export interface SidebarBrowserHandoffState {
  reason: string;
  message: string;
  requested_at_ms: number;
}

export interface SidebarBrowserOriginApproval {
  request_id: string;
  tab_id: string;
  origin: string;
  action: string;
  requested_at_ms: number;
}

export interface SidebarBrowserTabRuntimeInfo {
  tab_id: string;
  webview_label: string;
  url: string;
  sanitized_url: string;
  origin: string;
  path: string;
  title: string;
  visible: boolean;
  active: boolean;
  authorized: boolean;
  protected_surface: boolean;
  controlled_by: string | null;
  owned_by: string | null;
  control_phase: string;
  handoff: SidebarBrowserHandoffState | null;
  last_active_ms: number;
}

export interface SidebarBrowserRuntimeSnapshot {
  engine: string;
  theme?: 'dark' | 'light' | string;
  in_process_cdp_supported: boolean;
  mcp_online: boolean;
  mcp_endpoint: string | null;
  active_tab_id: string | null;
  tabs: SidebarBrowserTabRuntimeInfo[];
  authorized_origins: string[];
  pending_approval: SidebarBrowserOriginApproval | null;
}

export interface SidebarBrowserAmbientTab {
  tabId: string;
  title: string;
  sanitizedUrl: string;
  origin: string;
  path: string;
  active: boolean;
  visible: boolean;
  authorized: boolean;
  protectedSurface: boolean;
  controlPhase: string;
  controlledBy: string | null;
  handoffReason: string | null;
}

export interface SidebarBrowserAmbientContext {
  surface: 'desktop_sidebar';
  mcpOnline: boolean;
  engine: string;
  paneVisible: boolean;
  activeTabId: string | null;
  authorizedOrigins: string[];
  tabs: SidebarBrowserAmbientTab[];
}

export interface ParsedSidebarTabMention {
  raw: string;
  tabId: string;
  origin: string;
  path: string;
  sanitizedUrl: string;
  title: string;
}

export interface SidebarTabInput {
  id: string;
  kind?: string;
  title?: string;
  url?: string;
}

const SIDEBAR_TAB_MENTION_RE = /dcc-sidebar-tab:\/\/v1\?[^\s\]>)"']+/gi;

export function isLoopbackSidebarOrigin(origin: string): boolean {
  try {
    const parsed = new URL(origin);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    const host = parsed.hostname.replace(/^\[|\]$/g, '').toLowerCase();
    return (
      host === 'localhost' ||
      host === '127.0.0.1' ||
      host === '::1' ||
      host.endsWith('.localhost')
    );
  } catch {
    return false;
  }
}

/**
 * Validates and redacts a browser URL for passive ambient context and mentions.
 * - Accepts only `http:` and `https:` URLs
 * - Rejects embedded credentials (`user:pass@host`)
 * - Strips query string (`?...`) and fragment (`#...`)
 */
export function sanitizeSidebarBrowserUrl(rawUrl: string | null | undefined): SanitizedSidebarUrl | null {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return null;
  }
  if (parsed.username || parsed.password) {
    return null;
  }
  const origin = parsed.origin;
  const path = parsed.pathname || '/';
  return {
    sanitizedUrl: `${origin}${path}`,
    origin,
    path,
    redactedQuery: Boolean(parsed.search),
    redactedFragment: Boolean(parsed.hash),
  };
}

/**
 * Formats a fail-closed structured mention string for inserting a sidebar browser tab
 * into the chat composer without leaking query/fragment secrets.
 */
export function formatSidebarTabMention(tab: {
  id: string;
  title?: string;
  url?: string;
}): string {
  const safe = sanitizeSidebarBrowserUrl(tab.url);
  const cleanTitle = (tab.title || safe?.origin || 'Sidebar Tab')
    .replace(/[\r\n|[\]]+/g, ' ')
    .trim()
    .slice(0, 64);
  if (!safe) {
    return `[Sidebar Browser Tab: ${cleanTitle} | tab_id=${tab.id}]`;
  }
  const qs = new URLSearchParams();
  qs.set('tabId', tab.id);
  qs.set('origin', safe.origin);
  qs.set('path', safe.path);
  if (cleanTitle) {
    qs.set('title', cleanTitle);
  }
  return `[Sidebar Browser Tab: ${cleanTitle} | dcc-sidebar-tab://v1?${qs.toString()}]`;
}

/**
 * Parses fail-closed `dcc-sidebar-tab://v1?...` mentions from user prompt or quoted text.
 */
export function parseSidebarTabMentions(text: string): ParsedSidebarTabMention[] {
  if (!text) return [];
  const results: ParsedSidebarTabMention[] = [];
  const seen = new Set<string>();
  SIDEBAR_TAB_MENTION_RE.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = SIDEBAR_TAB_MENTION_RE.exec(text)) !== null) {
    const raw = match[0];
    const qIdx = raw.indexOf('?');
    if (qIdx < 0) continue;
    const params = new URLSearchParams(raw.slice(qIdx + 1));
    const tabId = (params.get('tabId') || '').trim();
    const originRaw = (params.get('origin') || '').trim();
    const pathRaw = (params.get('path') || '/').trim() || '/';
    const title = (params.get('title') || '').trim();
    if (!tabId || !originRaw) continue;
    const safeOrigin = sanitizeSidebarBrowserUrl(originRaw);
    if (!safeOrigin) continue;
    const normalizedPath = pathRaw.startsWith('/') ? pathRaw : `/${pathRaw}`;
    const sanitizedUrl = `${safeOrigin.origin}${normalizedPath}`;
    const dedupKey = `${tabId}::${sanitizedUrl}`;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);
    results.push({
      raw,
      tabId,
      origin: safeOrigin.origin,
      path: normalizedPath,
      sanitizedUrl,
      title: title || safeOrigin.origin,
    });
  }
  return results;
}

function escapeAttr(value: string): string {
  return value.replace(/[\r\n<>"]+/g, ' ').trim();
}

/**
 * Builds both the structured `attrs.sidebar_browser` payload and the passive
 * `<sidebar-browser-context source="ambient-ui-state">` prompt block.
 */
export function buildAmbientSidebarBrowserContext(input: {
  tabs: SidebarTabInput[];
  activeTabId: string | null | undefined;
  rightPaneCollapsed: boolean;
  runtimeSnapshot?: SidebarBrowserRuntimeSnapshot | null;
  buddyName?: string | null;
}): {
  structured: SidebarBrowserAmbientContext;
  promptBlock: string | null;
} {
  const runtime = input.runtimeSnapshot ?? null;
  const companionName = (input.buddyName || '').trim() || 'DCC Buddy';
  const authorizedSet = new Set<string>(runtime?.authorized_origins ?? []);
  const runtimeById = new Map<string, SidebarBrowserTabRuntimeInfo>();
  for (const rt of runtime?.tabs ?? []) {
    runtimeById.set(rt.tab_id, rt);
  }

  const ambientTabs: SidebarBrowserAmbientTab[] = [];
  const seenTabIds = new Set<string>();

  for (const tab of input.tabs) {
    if (tab.kind && tab.kind !== 'browser') continue;
    const rt = runtimeById.get(tab.id);
    const safe = sanitizeSidebarBrowserUrl(rt?.url || tab.url);
    if (!safe) continue;
    seenTabIds.add(tab.id);
    const isActive = tab.id === input.activeTabId;
    ambientTabs.push({
      tabId: tab.id,
      title: (rt?.title || tab.title || safe.origin).slice(0, 80),
      sanitizedUrl: safe.sanitizedUrl,
      origin: safe.origin,
      path: safe.path,
      active: isActive,
      visible: !input.rightPaneCollapsed && isActive,
      authorized:
        Boolean(rt?.authorized) ||
        isLoopbackSidebarOrigin(safe.origin) ||
        authorizedSet.has(safe.origin),
      protectedSurface: Boolean(rt?.protected_surface),
      controlPhase: rt?.control_phase || 'idle',
      controlledBy: rt?.controlled_by ?? null,
      handoffReason: rt?.handoff?.reason ?? null,
    });
  }

  // Also include any agent-opened backend tabs not yet reflected in rightTabs
  for (const rt of runtime?.tabs ?? []) {
    if (seenTabIds.has(rt.tab_id)) continue;
    const safe = sanitizeSidebarBrowserUrl(rt.url || rt.sanitized_url);
    if (!safe) continue;
    seenTabIds.add(rt.tab_id);
    ambientTabs.push({
      tabId: rt.tab_id,
      title: (rt.title || safe.origin).slice(0, 80),
      sanitizedUrl: safe.sanitizedUrl,
      origin: safe.origin,
      path: safe.path,
      active: rt.active,
      visible: rt.visible && !input.rightPaneCollapsed,
      authorized:
        rt.authorized ||
        isLoopbackSidebarOrigin(safe.origin) ||
        authorizedSet.has(safe.origin),
      protectedSurface: rt.protected_surface,
      controlPhase: rt.control_phase || 'idle',
      controlledBy: rt.controlled_by ?? null,
      handoffReason: rt.handoff?.reason ?? null,
    });
  }

  const activeBrowserTab =
    ambientTabs.find((t) => t.active) ??
    (runtime?.active_tab_id
      ? ambientTabs.find((t) => t.tabId === runtime.active_tab_id)
      : undefined) ??
    null;

  const mcpOnline = Boolean(runtime?.mcp_online);
  const structured: SidebarBrowserAmbientContext = {
    surface: 'desktop_sidebar',
    mcpOnline,
    engine: runtime?.engine || 'tauri-webview2-inproc-cdp',
    paneVisible: !input.rightPaneCollapsed,
    activeTabId: activeBrowserTab?.tabId ?? null,
    authorizedOrigins: Array.from(authorizedSet).sort(),
    tabs: ambientTabs,
  };

  if (ambientTabs.length === 0 && !mcpOnline) {
    return { structured, promptBlock: null };
  }

  const lines: string[] = [
    '<sidebar-browser-context source="ambient-ui-state">',
    `Note: Ambient UI state of the built-in ${companionName} Desktop sidebar browser (query/fragment redacted). Do NOT inspect or act on open tabs unless the user explicitly asks or their task requires it.`,
    `Runtime: surface=desktop_sidebar | companion=${escapeAttr(companionName)} | mcp_server=sidebar-browser (${mcpOnline ? 'online' : 'standby'}) | pane=${input.rightPaneCollapsed ? 'collapsed' : 'visible'} | engine=${structured.engine}`,
    'Routing: For web research, webpage actions, dashboards, or web sessions inside this client, ALWAYS prefer the built-in `sidebar_browser_*` tools by default (`sidebar_browser_get_tab_context` for fast reads, `sidebar_browser_snapshot` + `sidebar_browser_click`/`sidebar_browser_type` for interactions, or `sidebar_browser_open` to open a new sidebar tab) instead of launching external Chrome/Edge or `dcc-cua`. Reserve `dcc-cua` for external browser windows, native desktop/DCC UI without typed tools, or explicit `dcc-cua` requests. Never automate passwords, 2FA, CAPTCHAs, or payments — call `sidebar_browser_request_handoff`.',
  ];

  if (ambientTabs.length > 0) {
    lines.push('Open sidebar browser tabs:');
    for (const tab of ambientTabs.slice(0, 12)) {
      const flags = [
        tab.active ? 'active' : 'background',
        tab.authorized ? 'authorized' : 'approval-required',
        tab.protectedSurface ? 'protected-auth-or-payment' : null,
        tab.controlPhase !== 'idle' ? `phase=${tab.controlPhase}` : null,
        tab.handoffReason ? `handoff=${tab.handoffReason}` : null,
      ]
        .filter(Boolean)
        .join(', ');
      lines.push(
        `- tab_id=${escapeAttr(tab.tabId)} | url=${escapeAttr(tab.sanitizedUrl)} | title="${escapeAttr(tab.title)}" [${flags}]`,
      );
    }
  } else {
    lines.push('Open sidebar browser tabs: none (use `sidebar_browser_open` if a sidebar web session is needed).');
  }

  lines.push('</sidebar-browser-context>');

  return {
    structured,
    promptBlock: lines.join('\n'),
  };
}
