import type { Request, RunApproval } from './client';

export const STRUCTURED_APPROVAL_SCHEMA = 'cuemesh.ui/v1' as const;
export const STRUCTURED_APPROVAL_SOURCE = 'runtime_approval' as const;

const MAX_TITLE_BYTES = 160;
const MAX_DETAIL_BYTES = 768;
const MAX_OPTION_LABEL_BYTES = 160;
const MAX_OPTION_KIND_BYTES = 64;
const MAX_IDENTIFIER_BYTES = 256;
const MAX_OPTION_ID_BYTES = 128;
const MAX_OPTIONS = 8;
const OPTION_ID_PATTERN = /^[A-Za-z0-9._:-]+$/;
const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:@-]+$/;
const UNSAFE_TEXT_PATTERN = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/u;
const TOP_LEVEL_KEYS = ['schema', 'source', 'session_id', 'run_id', 'component', 'props', 'fallback_text'] as const;
const TEXT_PROP_KEYS = ['text'] as const;
const RUNTIME_PROP_KEYS = ['approval_id', 'expires_at', 'title', 'detail', 'options'] as const;
const OPTION_KEYS = ['id', 'kind', 'label'] as const;

export type RuntimeApprovalKind = 'allow_once' | 'reject_once';

export interface StructuredApprovalOption {
  id: string;
  kind: RuntimeApprovalKind;
  label: string;
}

export interface TextualApprovalOption {
  id: string;
  kind: string;
  label: string;
}

export interface StructuredApprovalScope {
  origin: typeof STRUCTURED_APPROVAL_SOURCE;
  session_id: string;
  run_id: string;
  approval_id: string;
}

export interface ValidStructuredRuntimeApproval {
  ok: true;
  kind: 'runtime_approval';
  scope: StructuredApprovalScope;
  title: string;
  detail: string;
  expires_at: string;
  options: StructuredApprovalOption[];
  fallback_text: string;
}

export interface ValidStructuredTextApproval {
  ok: true;
  kind: 'text';
  scope: StructuredApprovalScope;
  text: string;
  fallback_text: string;
}

export type StructuredApprovalValidation = ValidStructuredRuntimeApproval | ValidStructuredTextApproval;

export type StructuredApprovalRejectionReason =
  | 'invalid_payload'
  | 'invalid_approval'
  | 'unsupported_schema'
  | 'invalid_source'
  | 'session_mismatch'
  | 'run_mismatch'
  | 'approval_mismatch'
  | 'unsupported_component'
  | 'unadvertised_option'
  | 'option_mismatch';

export interface RejectedStructuredApproval {
  ok: false;
  reason: StructuredApprovalRejectionReason;
}

export type StructuredApprovalResult = StructuredApprovalValidation | RejectedStructuredApproval;
export type StructuredApprovalDecision = Extract<Request, { kind: 'decide_run_approval' }>;

export interface StructuredApprovalExpectation {
  sessionId: string;
  approval: RunApproval;
}

export interface TextualApprovalFallback {
  title: string;
  detail: string;
  options: TextualApprovalOption[];
  decisionScope?: Pick<StructuredApprovalDecision, 'kind' | 'run_id' | 'approval_id'>;
}

function reject(reason: StructuredApprovalRejectionReason): RejectedStructuredApproval {
  return { ok: false, reason };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function hasExactKeys(value: Record<string, unknown>, keys: readonly string[]) {
  const ownKeys = Reflect.ownKeys(value);
  return ownKeys.length === keys.length
    && ownKeys.every((key) => typeof key === 'string' && keys.includes(key));
}

function hasBoundedText(value: unknown, maxBytes: number, allowEmpty = false): value is string {
  if (typeof value !== 'string' || (!allowEmpty && value.trim().length === 0)) return false;
  if (UNSAFE_TEXT_PATTERN.test(value)) return false;
  return new TextEncoder().encode(value).byteLength <= maxBytes;
}

function hasIdentifier(value: unknown, pattern: RegExp, maxBytes: number): value is string {
  return typeof value === 'string'
    && new TextEncoder().encode(value).byteLength <= maxBytes
    && pattern.test(value);
}

function hasExpiry(value: unknown): value is string {
  return hasBoundedText(value, 64) && Number.isFinite(Date.parse(value));
}

function parseAdvertisedOptions(value: unknown): StructuredApprovalOption[] | undefined {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_OPTIONS) return undefined;
  const ids = new Set<string>();
  const result: StructuredApprovalOption[] = [];
  for (const candidate of value) {
    if (!isPlainRecord(candidate)
      || !hasIdentifier(candidate.id, OPTION_ID_PATTERN, MAX_OPTION_ID_BYTES)
      || (candidate.kind !== 'allow_once' && candidate.kind !== 'reject_once')
      || !hasBoundedText(candidate.label, MAX_OPTION_LABEL_BYTES)
      || ids.has(candidate.id)) return undefined;
    ids.add(candidate.id);
    result.push({ id: candidate.id, kind: candidate.kind, label: candidate.label });
  }
  return result;
}

function parseTextualOptions(value: unknown): TextualApprovalOption[] {
  if (!Array.isArray(value)) return [];
  const ids = new Set<string>();
  const result: TextualApprovalOption[] = [];
  for (const candidate of value) {
    if (result.length === MAX_OPTIONS) break;
    if (!isPlainRecord(candidate)
      || !hasIdentifier(candidate.id, OPTION_ID_PATTERN, MAX_OPTION_ID_BYTES)
      || !hasBoundedText(candidate.label, MAX_OPTION_LABEL_BYTES)
      || ids.has(candidate.id)) continue;
    ids.add(candidate.id);
    result.push({ id: candidate.id,
      kind: hasBoundedText(candidate.kind, MAX_OPTION_KIND_BYTES) ? candidate.kind : 'legacy',
      label: candidate.label });
  }
  return result;
}

export function validateStructuredApprovalUi(
  ui: unknown,
  expected: StructuredApprovalExpectation,
): StructuredApprovalResult {
  if (!isPlainRecord(ui)) return reject('invalid_payload');
  if (ui.schema !== STRUCTURED_APPROVAL_SCHEMA) return reject('unsupported_schema');
  if (!hasExactKeys(ui, TOP_LEVEL_KEYS)) return reject('invalid_payload');
  if (ui.source !== STRUCTURED_APPROVAL_SOURCE) return reject('invalid_source');

  const approval = expected.approval as unknown;
  if (!isPlainRecord(approval)) return reject('invalid_approval');
  if (!hasIdentifier(expected.sessionId, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    || !hasIdentifier(approval.run_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    || !hasIdentifier(approval.approval_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    || !hasExpiry(approval.expires_at)) return reject('invalid_approval');
  if (!hasIdentifier(ui.session_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    || ui.session_id !== expected.sessionId) return reject('session_mismatch');
  if (!hasIdentifier(ui.run_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    || ui.run_id !== approval.run_id) return reject('run_mismatch');
  if (!hasBoundedText(ui.fallback_text, MAX_DETAIL_BYTES)) return reject('invalid_payload');
  if (ui.component !== 'runtime_approval' && ui.component !== 'text') return reject('unsupported_component');
  if (!isPlainRecord(ui.props)) return reject('invalid_payload');

  const scope: StructuredApprovalScope = {
    origin: STRUCTURED_APPROVAL_SOURCE,
    session_id: ui.session_id,
    run_id: ui.run_id,
    approval_id: approval.approval_id,
  };

  if (ui.component === 'text') {
    if (!hasExactKeys(ui.props, TEXT_PROP_KEYS) || !hasBoundedText(ui.props.text, MAX_DETAIL_BYTES)) {
      return reject('invalid_payload');
    }
    return { ok: true, kind: 'text', scope, text: ui.props.text, fallback_text: ui.fallback_text };
  }

  if (!hasExactKeys(ui.props, RUNTIME_PROP_KEYS)) return reject('invalid_payload');
  if (ui.props.approval_id !== approval.approval_id) return reject('approval_mismatch');
  if (ui.props.expires_at !== approval.expires_at
    || !hasExpiry(ui.props.expires_at)) return reject('invalid_payload');
  if (!hasBoundedText(ui.props.title, MAX_TITLE_BYTES)
    || !hasBoundedText(ui.props.detail, MAX_DETAIL_BYTES)) return reject('invalid_payload');
  if (!Array.isArray(ui.props.options)
    || ui.props.options.length === 0
    || ui.props.options.length > MAX_OPTIONS) return reject('invalid_payload');

  const advertised = parseAdvertisedOptions(approval.options);
  if (!advertised) return reject('invalid_approval');
  const advertisedById = new Map(advertised.map((option) => [option.id, option]));
  const ids = new Set<string>();
  const options: StructuredApprovalOption[] = [];
  for (const candidate of ui.props.options) {
    if (!isPlainRecord(candidate) || !hasExactKeys(candidate, OPTION_KEYS)
      || !hasIdentifier(candidate.id, OPTION_ID_PATTERN, MAX_OPTION_ID_BYTES)
      || (candidate.kind !== 'allow_once' && candidate.kind !== 'reject_once')
      || !hasBoundedText(candidate.label, MAX_OPTION_LABEL_BYTES)
      || ids.has(candidate.id)) return reject('invalid_payload');
    const confirmed = advertisedById.get(candidate.id);
    if (!confirmed) return reject('unadvertised_option');
    if (confirmed.kind !== candidate.kind) return reject('option_mismatch');
    ids.add(candidate.id);
    options.push({ id: candidate.id, kind: candidate.kind, label: candidate.label });
  }
  if (options.length !== advertised.length) return reject('option_mismatch');

  return {
    ok: true,
    kind: 'runtime_approval',
    scope,
    title: ui.props.title,
    detail: ui.props.detail,
    expires_at: ui.props.expires_at,
    options,
    fallback_text: ui.fallback_text,
  };
}

export function buildTextualApprovalFallback(approval: RunApproval): TextualApprovalFallback {
  const candidate = approval as unknown;
  const record = isPlainRecord(candidate) ? candidate : {};
  const runId = hasIdentifier(record.run_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES) ? record.run_id : undefined;
  const approvalId = hasIdentifier(record.approval_id, IDENTIFIER_PATTERN, MAX_IDENTIFIER_BYTES)
    ? record.approval_id : undefined;
  const options = parseTextualOptions(record.options);
  return {
    title: typeof record.title === 'string' && record.title.trim() ? record.title : 'Agent 请求执行操作',
    detail: typeof record.detail === 'string' ? record.detail : '',
    options,
    decisionScope: runId && approvalId ? { kind: 'decide_run_approval', run_id: runId, approval_id: approvalId } : undefined,
  };
}
