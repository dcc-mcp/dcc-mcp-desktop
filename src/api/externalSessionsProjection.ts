import { normalizeExternalSourceId } from '../components/ExternalSourceIcon';
import type {
  ExternalProviderDescriptor,
  ExternalSessionDigest,
  LiveExternalMessage,
  LiveExternalSessionDetailResponse,
  LiveExternalSessionsResponse,
  LiveExternalSessionSummary,
  NativeResumeMode,
} from '../types/externalSessions';

// Project only the read contract. In particular, resume_spec and arbitrary image
// URLs from a transcript are not part of the workbench's web message model.
export function requireExternalPayload(condition: unknown): asserts condition {
  if (!condition) throw new Error('Invalid external sessions response');
}

function record(value: unknown): Record<string, unknown> {
  requireExternalPayload(value && typeof value === 'object' && !Array.isArray(value));
  return value as Record<string, unknown>;
}

function array(value: unknown): unknown[] {
  requireExternalPayload(Array.isArray(value));
  return value;
}

function text(value: unknown): string {
  requireExternalPayload(typeof value === 'string');
  return value;
}

function nullable(value: unknown): string | null {
  return value == null ? null : text(value);
}

function count(value: unknown): number {
  requireExternalPayload(typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
  return value;
}

function flag(value: unknown): boolean {
  requireExternalPayload(typeof value === 'boolean');
  return value;
}

function resumeMode(value: unknown): NativeResumeMode {
  requireExternalPayload(value === 'acp_thread_resume' || value === 'cli_resume' ||
    value === 'child_conversation' || value === 'fork_only');
  return value;
}

export function projectExternalProviders(payload: unknown): ExternalProviderDescriptor[] {
  const data = record(payload);
  requireExternalPayload(data.contract_version === undefined || data.contract_version === 'cuemesh.external-sessions.v1');
  return array(data.providers).map((item) => {
    const provider = record(item);
    const caps = record(provider.capabilities);
    return {
      id: text(provider.id),
      aliases: array(provider.aliases).map(text),
      display_name: text(provider.display_name),
      icon_id: text(provider.icon_id),
      data_roots: array(provider.data_roots).map(text),
      available: flag(provider.available),
      capabilities: {
        can_list: flag(caps.can_list),
        can_read: flag(caps.can_read),
        can_search: flag(caps.can_search),
        can_digest: flag(caps.can_digest),
        can_native_resume: flag(caps.can_native_resume),
        can_fork: flag(caps.can_fork),
        native_resume_mode: resumeMode(caps.native_resume_mode),
      },
    };
  });
}

function sessionFields(row: Record<string, unknown>) {
  const source = text(row.source);
  const external_id = text(row.external_id);
  requireExternalPayload(source.trim() && external_id.trim());
  return {
    source,
    external_id,
    icon_id: text(row.icon_id),
    title: text(row.title),
    project_dir: nullable(row.project_dir),
    space_name: nullable(row.space_name),
    git_branch: nullable(row.git_branch),
    message_count: count(row.message_count),
  };
}

function summary(value: unknown): LiveExternalSessionSummary {
  const row = record(value);
  return {
    ...sessionFields(row),
    id: text(row.id),
    preview: text(row.preview),
    updated_at: text(row.updated_at),
    updated_epoch: count(row.updated_epoch),
    file_path: text(row.file_path),
    can_native_resume: flag(row.can_native_resume),
    native_resume_mode: resumeMode(row.native_resume_mode),
    resume_command: nullable(row.resume_command),
  };
}

function message(value: unknown): LiveExternalMessage {
  const row = record(value);
  requireExternalPayload(row.role === 'user' || row.role === 'assistant');
  const result: LiveExternalMessage = {
    id: text(row.id),
    role: row.role,
    text: text(row.text),
    timestamp: nullable(row.timestamp),
    model: nullable(row.model),
  };
  if (row.attachments !== undefined) {
    result.attachments = array(row.attachments).map((item) => {
      const attachment = record(item);
      return { kind: text(attachment.kind), media_type: nullable(attachment.media_type) ?? undefined };
    });
  }
  return result;
}

export function projectExternalSessions(payload: unknown): LiveExternalSessionsResponse {
  const data = record(payload);
  const counts = Object.entries(record(data.counts)).map(([key, n]) => [key, count(n)]);
  return {
    generated_at: text(data.generated_at),
    sessions: array(data.sessions).map(summary),
    counts: Object.fromEntries(counts),
    truncated: flag(data.truncated),
    ...(data.scanned_per_provider !== undefined && { scanned_per_provider: count(data.scanned_per_provider) }),
  };
}

function checkIdentity(row: Record<string, unknown>, source: string, externalId: string) {
  requireExternalPayload(row.source === normalizeExternalSourceId(source) && row.external_id === externalId);
}

export function projectExternalDetail(
  payload: unknown, source: string, externalId: string,
): LiveExternalSessionDetailResponse {
  const data = record(payload);
  requireExternalPayload(data.mode === 'full');
  checkIdentity(record(data.session), source, externalId);
  return { session: summary(data.session), messages: array(data.messages).map(message) };
}

export function projectExternalDigest(
  payload: unknown, source: string, externalId: string,
): ExternalSessionDigest {
  const data = record(payload);
  requireExternalPayload(data.mode === 'digest');
  checkIdentity(record(data.session), source, externalId);
  const digest = record(data.digest);
  checkIdentity(digest, source, externalId);
  return {
    ...sessionFields(digest),
    summary: text(digest.summary),
    recent_turns: array(digest.recent_turns).map(message),
    prompt_context: text(digest.prompt_context),
    estimated_tokens: count(digest.estimated_tokens),
  };
}
