import type {
  ArtifactReviewStatus,
  CueAgent,
  CueAgentTemplate,
  CueBackupSnapshot,
  CueMessage,
  CueModelCatalog,
  CueModelCatalogIndex,
  CueOutboxItem,
  CuePromptContext,
  CueSession,
  CueTargetEntity,
  CueTeamRun,
  CueTeamWorkflow,
  CueWorkItem,
  CueWorkspaceGrant,
  CueWebhookTrigger,
  WorkspaceGrantRole,
  WorkItemStatus,
} from './types';

export interface CueMeshSdkOptions {
  baseUrl?: string;
  bearerToken?: string;
}

export interface RunSubmissionOptions {
  content: string;
  context?: CuePromptContext;
  options?: {
    model?: string;
    effort?: 'low' | 'medium' | 'high';
    tier?: 'standard' | 'fast';
  };
  idempotencyKey?: string;
}

/**
 * Spec-complete HTTP & Cursor SSE client for CueMesh (/api/v1/*).
 * Reusable across Chatbot, Personal Agent, Agent Team, Desktop, and AuroraView hosts.
 */
export class CueMeshSdkClient {
  private baseUrl: string;
  private bearerToken?: string;

  constructor(options: CueMeshSdkOptions = {}) {
    this.baseUrl = (options.baseUrl ?? 'http://127.0.0.1:7474').replace(/\/$/, '');
    this.bearerToken = options.bearerToken;
  }

  setBaseUrl(url: string): void {
    this.baseUrl = url.replace(/\/$/, '');
  }

  setBearerToken(token?: string): void {
    this.bearerToken = token;
  }

  // ---------------------------------------------------------------------------
  // 1. Discovery, Runtimes & Providers
  // ---------------------------------------------------------------------------
  async probeRuntime(): Promise<{
    product: string;
    storage: string;
    storage_mode: string;
  } | null> {
    try {
      const controller = new AbortController();
      const timer = globalThis.setTimeout(() => controller.abort(), 650);
      const res = await fetch(`${this.baseUrl}/api/v1/runtime`, {
        headers: this.headers(),
        signal: controller.signal,
      });
      globalThis.clearTimeout(timer);
      if (!res.ok) return null;
      return (await res.json()) as { product: string; storage: string; storage_mode: string };
    } catch {
      return null;
    }
  }

  async getRuntimes(): Promise<{
    runtimes: unknown[];
    installed_commands: string[];
  }> {
    return this.request('/api/v1/runtimes');
  }

  async probeProvider(providerId: string): Promise<{ operation_id: string; state: string }> {
    return this.request(`/api/v1/providers/${encodeURIComponent(providerId)}/checks`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // ---------------------------------------------------------------------------
  // 2. Agents, Templates & Run Options
  // ---------------------------------------------------------------------------
  async listAgents(): Promise<{ items: CueAgent[]; templates: CueAgentTemplate[] }> {
    return this.request('/api/v1/agents');
  }

  async createAgentFromTemplate(payload: {
    template_id: string;
    name: string;
    avatar?: string;
    description?: string;
    instructions?: string;
  }): Promise<CueAgent> {
    const res = await fetch(`${this.baseUrl}/api/v1/agents`, {
      method: 'POST',
      headers: this.headers(),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(`CueMesh API ${res.status} (/api/v1/agents)`);
    }
    const created = (await res.json()) as CueAgent;
    const headerEtag = res.headers.get('etag');
    return headerEtag ? { ...created, etag: headerEtag } : created;
  }

  async updateAgentProfile(
    agentId: string,
    etag: string,
    patch: Partial<Pick<CueAgent, 'name' | 'avatar' | 'description' | 'instructions'>>,
  ): Promise<CueAgent> {
    const path = `/api/v1/agents/${encodeURIComponent(agentId)}`;
    const res = await fetch(`${this.baseUrl}${path}`, {
      method: 'PATCH',
      headers: this.headers({ 'If-Match': etag }),
      body: JSON.stringify(patch),
    });
    if (!res.ok) {
      throw new Error(`CueMesh API ${res.status} (${path})`);
    }
    const updated = (await res.json()) as CueAgent;
    const headerEtag = res.headers.get('etag');
    return {
      ...updated,
      etag: headerEtag || updated.etag || etag,
    };
  }

  async getRunOptions(agentId: string): Promise<{
    models: string[];
    efforts: string[];
    tiers: string[];
    fast_models: string[];
  }> {
    return this.request(`/api/v1/agents/${encodeURIComponent(agentId)}/run-options`);
  }

  /**
   * Unified model catalog: the single source of truth for model pickers.
   * With an agent id, returns that agent's catalog; without, every agent's.
   */
  async getModelCatalog(agentId: string, refresh?: boolean, signal?: AbortSignal): Promise<CueModelCatalog>;
  async getModelCatalog(agentId?: undefined, refresh?: boolean, signal?: AbortSignal): Promise<CueModelCatalogIndex>;
  async getModelCatalog(
    agentId?: string,
    refresh = false,
    signal?: AbortSignal,
  ): Promise<CueModelCatalog | CueModelCatalogIndex> {
    const params = new URLSearchParams();
    if (agentId) params.set('agent', agentId);
    if (refresh) params.set('refresh', 'true');
    const qs = params.toString();
    return this.request(`/api/v1/models/catalog${qs ? `?${qs}` : ''}`, signal ? { signal } : {});
  }

  // ---------------------------------------------------------------------------
  // 3. Sessions, Messages, Durable Runs, Import/Export & Images
  // ---------------------------------------------------------------------------
  async listSessions(): Promise<{ items: CueSession[] }> {
    return this.request('/api/v1/sessions');
  }

  async createSession(agentId: string): Promise<CueSession> {
    return this.request('/api/v1/sessions', {
      method: 'POST',
      body: JSON.stringify({ agent_id: agentId }),
    });
  }

  async listMessages(sessionId: string): Promise<{
    items: CueMessage[];
    event_cursor: number;
  }> {
    return this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/messages`);
  }

  async startSessionRun(
    sessionId: string,
    submission: RunSubmissionOptions,
  ): Promise<{ id: string; status: string }> {
    const key = submission.idempotencyKey ?? `run_${sessionId}_${Date.now()}`;
    return this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': key },
      body: JSON.stringify({
        content: submission.content,
        context: submission.context,
        options: submission.options,
      }),
    });
  }

  subscribeRunEvents(
    runId: string,
    onEvent: (eventType: string, data: unknown) => void,
    after = -1,
  ): () => void {
    const es = new EventSource(
      `${this.baseUrl}/api/v1/runs/${encodeURIComponent(runId)}/events?after=${after}`,
    );
    es.onmessage = (ev) => {
      try {
        onEvent('message', JSON.parse(ev.data));
      } catch {
        // Ignore malformed delta
      }
    };
    return () => es.close();
  }

  async cancelRun(runId: string): Promise<void> {
    await this.request(`/api/v1/runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async exportSessionTranscript(sessionId: string): Promise<string> {
    const res = await fetch(
      `${this.baseUrl}/api/v1/sessions/${encodeURIComponent(sessionId)}/export`,
      { headers: this.headers({ Accept: 'text/plain' }) },
    );
    if (!res.ok) throw new Error(`Export failed: HTTP ${res.status}`);
    return res.text();
  }

  async importSessionTranscript(payload: {
    agent_id: string;
    messages: Array<{ role: 'user' | 'assistant'; content: string; created_at?: string }>;
  }): Promise<CueSession> {
    return this.request('/api/v1/sessions/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async uploadSessionImage(
    sessionId: string,
    payload: { name: string; mime_type: string; data: string },
  ): Promise<{ id: string }> {
    return this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/images`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  // ---------------------------------------------------------------------------
  // 4. MCP Apps Sandboxed Bridge (/sessions/{id}/mcp-apps)
  // ---------------------------------------------------------------------------
  async launchMcpApp(
    sessionId: string,
    payload: { server_id: string; tool: string; arguments: Record<string, unknown> },
  ): Promise<{ app_id: string; tool: string; tool_result: unknown }> {
    return this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/mcp-apps`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async callMcpAppTool(
    sessionId: string,
    appId: string,
    payload: { name: string; arguments: Record<string, unknown> },
  ): Promise<unknown> {
    return this.request(
      `/api/v1/sessions/${encodeURIComponent(sessionId)}/mcp-apps/${encodeURIComponent(appId)}/tools/call`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    );
  }

  // ---------------------------------------------------------------------------
  // 5. Outbox (/inbox), Approvals & Portable Backups
  // ---------------------------------------------------------------------------
  async listInbox(view: 'all' | 'unread' | 'archived' = 'all'): Promise<{
    items: CueOutboxItem[];
    sync_cursor: number;
  }> {
    return this.request(`/api/v1/inbox?view=${view}&limit=50`);
  }

  async markInboxRead(itemId: string, through: number): Promise<void> {
    await this.request(`/api/v1/inbox/${encodeURIComponent(itemId)}/read`, {
      method: 'PUT',
      body: JSON.stringify({ through }),
    });
  }

  async patchInboxItem(
    itemId: string,
    etag: string,
    patch: { pinned?: boolean; archived?: boolean },
  ): Promise<CueOutboxItem> {
    return this.request(`/api/v1/inbox/${encodeURIComponent(itemId)}`, {
      method: 'PATCH',
      headers: { 'If-Match': etag },
      body: JSON.stringify(patch),
    });
  }

  async decideApproval(
    approvalId: string,
    decision: 'approved' | 'rejected',
  ): Promise<void> {
    await this.request(`/api/v1/approvals/${encodeURIComponent(approvalId)}`, {
      method: 'POST',
      body: JSON.stringify({ decision }),
    });
  }

  async confirmDccPlan(
    sessionId: string,
    messageId: string,
    instanceId: string,
  ): Promise<void> {
    await this.request(`/api/v1/sessions/${encodeURIComponent(sessionId)}/dcc-plan`, {
      method: 'POST',
      body: JSON.stringify({ message_id: messageId, instance_id: instanceId }),
    });
  }

  async listBackups(): Promise<{ items: CueBackupSnapshot[] }> {
    return this.request('/api/v1/backups');
  }

  async createBackup(): Promise<{ id: string; created_at: string; bytes: number }> {
    return this.request('/api/v1/backups', {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  async restoreBackup(backupId: string): Promise<{ restore_id: string; location: string }> {
    return this.request(`/api/v1/backups/${encodeURIComponent(backupId)}/restore`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // ---------------------------------------------------------------------------
  // 6. Workspaces, Work-Items, Artifacts, Grants, Triggers & Team Workflows
  // ---------------------------------------------------------------------------
  async listWorkItems(workspaceId: string): Promise<{ items: CueWorkItem[] }> {
    return this.request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/work-items`);
  }

  async createWorkItem(
    workspaceId: string,
    payload: { title: string; description?: string; session_id?: string },
  ): Promise<CueWorkItem> {
    return this.request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/work-items`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async patchWorkItem(
    workspaceId: string,
    itemId: string,
    revision: number,
    patch: { status?: WorkItemStatus; assignee?: string | null },
  ): Promise<CueWorkItem> {
    return this.request(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/work-items/${encodeURIComponent(itemId)}`,
      {
        method: 'PATCH',
        headers: { 'If-Match': `"${revision}"` },
        body: JSON.stringify({ ...patch, revision }),
      },
    );
  }

  async dispatchWorkItemBot(
    workspaceId: string,
    itemId: string,
    botId: string,
  ): Promise<{ run_id: string }> {
    return this.request(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/work-items/${encodeURIComponent(itemId)}/runs`,
      {
        method: 'POST',
        headers: { 'Idempotency-Key': `wi_run_${itemId}_${Date.now()}` },
        body: JSON.stringify({ bot_id: botId }),
      },
    );
  }

  async reviewArtifactVersion(
    workspaceId: string,
    itemId: string,
    artifactId: string,
    version: number,
    decision: Exclude<ArtifactReviewStatus, 'pending'>,
    note?: string,
  ): Promise<void> {
    await this.request(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/work-items/${encodeURIComponent(itemId)}/artifacts/${encodeURIComponent(artifactId)}/versions/${version}/review`,
      {
        method: 'PUT',
        body: JSON.stringify({ decision, note }),
      },
    );
  }

  async createWorkspaceGrant(
    workspaceId: string,
    payload: { label: string; role: WorkspaceGrantRole; kind: 'device' | 'plugin' },
  ): Promise<CueWorkspaceGrant> {
    return this.request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/grants`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async revokeWorkspaceGrant(workspaceId: string, grantId: string): Promise<void> {
    await this.request(
      `/api/v1/workspaces/${encodeURIComponent(workspaceId)}/grants/${encodeURIComponent(grantId)}`,
      { method: 'DELETE' },
    );
  }

  async createWebhookTrigger(
    workspaceId: string,
    payload: {
      name: string;
      event_type_filter: string;
      secret_env: string;
      dispatch_bot_id?: string | null;
    },
  ): Promise<CueWebhookTrigger> {
    return this.request(`/api/v1/workspaces/${encodeURIComponent(workspaceId)}/triggers`, {
      method: 'POST',
      body: JSON.stringify(payload),
    });
  }

  async listTeamWorkflows(): Promise<{ items: CueTeamWorkflow[] }> {
    return this.request('/api/v1/team-workflows');
  }

  async startTeamWorkflowRun(
    workflowId: string,
    targetId: string,
    input: Record<string, string>,
  ): Promise<CueTeamRun> {
    return this.request(`/api/v1/team-workflows/${encodeURIComponent(workflowId)}/runs`, {
      method: 'POST',
      headers: { 'Idempotency-Key': `wf_${workflowId}_${Date.now()}` },
      body: JSON.stringify({ instance_id: targetId, input }),
    });
  }

  async cancelTeamRun(runId: string): Promise<void> {
    await this.request(`/api/v1/team-runs/${encodeURIComponent(runId)}/cancel`, {
      method: 'POST',
      body: JSON.stringify({}),
    });
  }

  // ---------------------------------------------------------------------------
  // 7. DCC Context Extension (/dcc/* & /studio/*)
  // ---------------------------------------------------------------------------
  async listDccInstances(): Promise<{ items: CueTargetEntity[] }> {
    return this.request('/api/v1/dcc/instances');
  }

  private headers(extra?: Record<string, string>): Record<string, string> {
    const base: Record<string, string> = {
      Accept: 'application/json',
      'Content-Type': 'application/json',
      ...extra,
    };
    if (this.bearerToken) {
      base.Authorization = `Bearer ${this.bearerToken}`;
    }
    return base;
  }

  private async request<T>(
    path: string,
    init: Omit<RequestInit, 'headers'> & { headers?: Record<string, string> } = {},
  ): Promise<T> {
    const res = await fetch(`${this.baseUrl}${path}`, {
      ...init,
      headers: this.headers(init.headers),
    });
    if (!res.ok) {
      throw new Error(`CueMesh API ${res.status} (${path})`);
    }
    if (res.status === 204) {
      return undefined as T;
    }
    return (await res.json()) as T;
  }
}

export const defaultCueMeshClient = new CueMeshSdkClient();
