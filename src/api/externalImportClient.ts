/**
 * CueMesh HTTP client for read-only local ecosystem importers
 * (Codex, Claude Code, and Antigravity).
 */

import { resolveCueMeshOrigin } from '../platform/platformAdapter';
import { loopbackAwareFetch as fetch } from './tauriLoopbackFetch';

export type ExternalImportSourceId = 'codex' | 'claude-code' | 'antigravity';

export interface ScannedExternalSession {
  external_id: string;
  title: string;
  project_dir?: string;
  git_branch?: string;
  updated_at?: string;
  message_count: number;
  already_imported: boolean;
}

export interface ScannedExternalMemory {
  id: string;
  label: string;
  path: string;
  preview: string;
  bytes: number;
}

export interface ScannedExternalSource {
  source: ExternalImportSourceId;
  available: boolean;
  root_dir: string;
  sessions: ScannedExternalSession[];
  memories: ScannedExternalMemory[];
}

export interface ExternalImportExecuteResult {
  source: string;
  imported_sessions: Array<{
    session_id: string;
    external_id: string;
    title: string;
    messages: number;
  }>;
  skipped_sessions: string[];
  imported_memories: number;
  errors: string[];
}

function authHeaders(): Record<string, string> {
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  try {
    const token =
      typeof window !== 'undefined' ? window.localStorage.getItem('cuemesh_token') : null;
    if (token && token.trim()) {
      headers.Authorization = `Bearer ${token.trim()}`;
    }
  } catch {
    // Ignore storage access failures.
  }
  return headers;
}

export async function scanExternalSources(
  sources?: ExternalImportSourceId[],
  limit = 60,
): Promise<ScannedExternalSource[]> {
  const origin = resolveCueMeshOrigin();
  const res = await fetch(`${origin}/api/v1/import/scan`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({ sources, limit }),
  });
  if (!res.ok) {
    throw new Error(`Import scan failed (${res.status})`);
  }
  const body = (await res.json()) as { sources?: ScannedExternalSource[] };
  return Array.isArray(body.sources) ? body.sources : [];
}

export async function executeExternalImport(params: {
  agentId: string;
  source: ExternalImportSourceId;
  sessionIds: string[];
  memoryIds: string[];
}): Promise<ExternalImportExecuteResult> {
  const origin = resolveCueMeshOrigin();
  const res = await fetch(`${origin}/api/v1/import/execute`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      agent_id: params.agentId,
      source: params.source,
      session_ids: params.sessionIds,
      memory_ids: params.memoryIds,
    }),
  });
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(text || `Import execute failed (${res.status})`);
  }
  return (await res.json()) as ExternalImportExecuteResult;
}
