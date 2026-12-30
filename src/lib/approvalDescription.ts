import { isGatewayApprovalTitle, linkedGatewayOperation } from './gatewayApproval.ts';
import { parseCommandReceipt } from './commandReceipts.ts';

export interface ApprovalOptionSummary {
  id?: string;
  label?: string;
  kind?: string | null;
}

export interface ApprovalToolUpdate {
  event_type?: string;
  session_id?: string;
  seq?: number;
  data?: {
    run_id?: string | null;
    session_id?: string | null;
    tool_id?: string | null;
    tool_call_id?: string | null;
    call_id?: string | null;
    tool_name?: string | null;
    kind?: string | null;
    tool_transport?: string | null;
    command_receipt?: unknown;
    title?: string | null;
    status?: string | null;
    arguments?: unknown;
    input?: unknown;
  };
}

export type ApprovalDescriptionTranslate = (key: string, fallback: string) => string;

/** Translate only the canonical single-use decisions. A custom action's
 * provider-supplied description may carry a different or narrower scope. */
export function oneTimeApprovalLabel(option: ApprovalOptionSummary, t: ApprovalDescriptionTranslate) {
  if (option.kind === 'allow_once' && option.label === 'Allow once') {
    return t('approval.allowOnce', option.label);
  }
  if (option.kind === 'reject_once' && option.label === 'Decline') {
    return t('approval.decline', option.label);
  }
  return option.label;
}

export interface CommandExecutionApprovalIdentity {
  session_scope?: string | null;
  network_target?: string | null;
  thread_id?: string | null;
  turn_id?: string | null;
  item_id?: string | null;
  approval_id?: string | null;
  kind?: string | null;
  environment_id?: string | null;
  command?: string | null;
  cwd?: string | null;
  reason?: string | null;
  identity_source?: string | null;
}

export interface ApprovalDescriptionInput {
  approval_id?: string;
  call_id?: string;
  run_id?: string;
  title?: string | null;
  detail?: string | null;
  callId?: string | null;
  events?: ApprovalToolUpdate[];
  runId?: string | null;
  sessionId?: string | null;
  identified?: boolean | null;
  nativeCommandIdentified?: boolean;
  approvalKind?: string | null;
  commandExecution?: CommandExecutionApprovalIdentity | null;
  t?: ApprovalDescriptionTranslate;
}

export interface ApprovalDescription {
  title: string;
  detail: string;
  identified: boolean;
  persistentGrantRecommended: boolean;
  hasResolvedDetail: boolean;
}

export interface ApprovalToolContext {
  remember(event: ApprovalToolUpdate): void;
  snapshot(): ApprovalToolUpdate[];
  forgetRun(runId: string): void;
  clear(): void;
}

const GENERIC_TITLES = new Set([
  'approve runtime action',
  'approve command execution',
  'unidentified command execution',
  'permission required',
  'unidentified runtime action',
  'operation and arguments unavailable',
  'agent 请求执行操作',
  '无法识别的操作',
  '无法识别的操作与参数',
  '特定できない操作',
  '操作と引数を特定できません',
]);
const SENSITIVE_KEYS = /^(?:token|access[_-]?token|refresh[_-]?token|client[_-]?secret|password|secret|api[_-]?key|authorization|credential|cookie|session[_-]?key|private[_-]?key)$/i;
// Paths may contain spaces in directory and file names. Escape-aware scanning
// distinguishes literal "\\" separators from JSON control escapes, and never
// crosses field, quote, URL, or prose boundaries.
const PATH_STOP = new Set([';', ',', '"', "'", '{', '}', '`', '<', '>', '\r', '\n']);
const FIELD_START = /^[A-Za-z_][A-Za-z0-9_.-]*\s*[:=]/u;
const PROSE_STOP = /^(?:for|and|note|object_type|dag|ok|then|but|or|from|to|at|in|on|of|by|as|per|via)\b/iu;
const TOOL_UPDATE_EVENTS = new Set(['prompt.tool.started', 'prompt.tool.updated', 'prompt.tool.completed']);
const MAX_TITLE_CHARS = 120;
const MAX_DETAIL_CHARS = 320;
const MAX_ARGUMENT_VALUE_CHARS = 64;
const MAX_ARGUMENTS = 4;
const MAX_TOOL_CONTEXT = 128;
const MAX_TOOL_CONTEXT_RUNS = 8;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function cleanText(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069<>]/gu, ' ').replace(/\s+/gu, ' ').trim();
}

export function isGenericApprovalTitle(value: string): boolean {
  return GENERIC_TITLES.has(value.trim().toLowerCase().replace(/\s+/gu, ' '));
}

export function isNativeCommandApprovalTitle(value: string): boolean {
  return /^(?:Approve command execution|Unidentified command execution|Run command:.*)$/iu.test(value.trim());
}

const VALID_COMMAND_IDENTITY_SOURCES = new Set(['correlated_item', 'request_params']);

function optionalCleanString(value: unknown): string | undefined {
  const clean = exactIdentifier(value);
  return clean || undefined;
}

export function parseCommandExecutionIdentity(value: unknown): CommandExecutionApprovalIdentity | undefined {
  if (!isRecord(value)) return undefined;
  const parsed: CommandExecutionApprovalIdentity = {};
  for (const key of [
    'session_scope',
    'network_target',
    'thread_id',
    'turn_id',
    'item_id',
    'approval_id',
    'kind',
    'environment_id',
    'command',
    'cwd',
    'reason',
    'identity_source',
  ] as const) {
    const str = optionalCleanString(value[key]);
    if (key === 'network_target' && str && !/^(?:https?|socks5Tcp|socks5Udp):\/\/[a-zA-Z0-9.:[\]-]{1,253}$/.test(str)) {
      return { identity_source: 'unidentified' };
    }
    if (str !== undefined) parsed[key] = str;
  }
  return parsed;
}

/** A directory-specific decision needs a readable location. Never display
 * credentials, home account names, control characters or ambiguous traversal. */
export function approvalDirectoryLabel(path?: string | null): string | undefined {
  if (typeof path !== 'string' || !path || path.length > 240 || path !== path.trim() ||
      /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(path)) return;
  const normalized = path.replaceAll('\\', '/');
  if (normalized.startsWith('//') || normalized.includes('://')) return;
  const home = /^(?:[a-z]:)?\/(?:users|home)\/[^/]+(?:\/|$)/i.exec(normalized);
  const drive = /^[a-z]:\//i.exec(normalized);
  const prefix = home ? '~' : drive ? drive[0].slice(0, 2) : normalized.startsWith('/') ? '/' : '';
  const rest = normalized.slice(home?.[0].length ?? drive?.[0].length ?? prefix.length);
  const parts = rest.replace(/\/$/, '').split('/');
  if (parts.some(part => !part || part === '.' || part === '..' || part !== part.trim() ||
      !/^[\p{L}\p{N}\p{M} _.()-]{1,88}$/u.test(part) || SENSITIVE_KEYS.test(part) ||
      /^(?:\.env|\.ssh|\.aws|\.gnupg|gh[pousr]_|github_pat_|sk-)/i.test(part) ||
      redactValue(part) !== part)) return;
  return [prefix, ...parts].filter(Boolean).join(' › ');
}

/** Only the provider can offer an approval cached in a reusable, exact native thread. */
export function nativeSessionOption(
  identity: CommandExecutionApprovalIdentity | undefined, identified: boolean, option: ApprovalOptionSummary,
): boolean {
  return identified && !!identity && identity.kind === 'command' &&
    VALID_COMMAND_IDENTITY_SOURCES.has(identity.identity_source ?? '') && !!identity.command?.trim() &&
    !!identity.thread_id?.trim() && !!identity.turn_id?.trim() && !!identity.item_id?.trim() &&
    option.kind === 'allow_always' && (
      identity.session_scope === 'native_thread' && option.id === 'acceptForSession' ||
      identity.session_scope === 'cuemesh_command' && option.id === 'allowCommandForSession' &&
        !!approvalDirectoryLabel(identity.cwd) && !identity.network_target && !identity.approval_id &&
        Array.from(identity.command).length <= MAX_DETAIL_CHARS
    );
}

export function isNativeCommandApprovalContext(input: {
  title?: string | null;
  detail?: string | null;
  approvalKind?: string | null;
  commandExecution?: unknown;
  t?: ApprovalDescriptionTranslate;
}): boolean {
  const t: ApprovalDescriptionTranslate = input.t ?? ((_key, fallback) => fallback);
  const unidentifiedCommandDetail = cleanText(t(
    'approval.unidentifiedCommandDetail',
    'Command identity is unavailable. Reject this request or stop the run, then inspect the runtime trace.',
  ));
  return exactIdentifier(input.approvalKind).toLowerCase() === 'command_execution'
    || isRecord(input.commandExecution)
    || isNativeCommandApprovalTitle(cleanText(input.title))
    || (Boolean(unidentifiedCommandDetail) && cleanText(input.detail) === unidentifiedCommandDetail);
}

function unescapeToken(value: string): string {
  return value.replace(/\\u([0-9a-f]{4})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\(.)/gu, '$1');
}

function unescapeJsonString(value: string): string {
  return value.replace(/\\u([0-9a-f]{4})/giu, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)))
    .replace(/\\(["\\/])/gu, '$1');
}

const JSON_PAIR = /"((?:[^"\\]|\\.)*)"\s*:\s*("(?:[^"\\]|\\.)*"|[-+]?\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|true|false|null)/gu;

function redactJsonTokens(value: string): string {
  const replacer = (match: string, key: string, rawValue: string) => {
    const cleanKey = unescapeToken(key);
    const cleanValue = unescapeToken(rawValue);
    const sensitive = SENSITIVE_KEYS.test(cleanKey)
      || /sk-[A-Za-z0-9]+/u.test(cleanValue)
      || /\bBearer\s+\S+/iu.test(cleanValue);
    if (!sensitive) return match;
    return `"${key}":${rawValue.startsWith('"') ? '"[REDACTED]"' : '[REDACTED]'}`;
  };
  let current = value;
  for (let pass = 0; pass < 4; pass += 1) {
    const next = current.replace(JSON_PAIR, replacer);
    if (next === current) break;
    current = next;
  }
  return current;
}

function redactEscapedJsonTokens(value: string, depth = 0): string {
  if (depth > 5) return redactJsonTokens(value);
  let current = value;
  while (depth < 6) {
    let changed = false;
    const next = current.replace(/"((?:[^"\\]|\\.)*)"/gu, (literal) => {
      // Decode one nesting level to find JSON pairs inside an escaped payload,
      // then restore the original escaping so deeper payloads stay intact.
      const decoded = unescapeJsonString(literal.slice(1, -1));
      if (!/"(?:[^"\\]|\\.)*"\s*:\s*(?:"(?:[^"\\]|\\.)*"|[-+]?\d+(?:\.\d+)?)/u.test(decoded)) return literal;
      const redacted = redactEscapedJsonTokens(decoded, depth + 1);
      if (redacted === decoded) return literal;
      changed = true;
      return `"${JSON.stringify(redacted).slice(1, -1)}"`;
    });
    if (!changed) break;
    current = next;
  }
  return redactJsonTokens(current);
}

interface PathRoot {
  length: number;
  escaped: boolean;
  unc: boolean;
}

const PATH_ROOT_START = /[A-Za-z~\\/]/u;
// UNC host names may contain Unicode letters, digits, and dots (IDN / local hosts).
const UNC_HOST = /[^\s\\/"'`{}<>;,:=?&#%+~[\]()!@$^|]/u;
const ESCAPED_UNC_ROOT = new RegExp(`^(\\\\{4})(${UNC_HOST.source}+)(?:(\\\\{2})|/)`, 'u');
const LITERAL_UNC_ROOT = new RegExp(`^(\\\\{2})(${UNC_HOST.source}+)(?:(\\\\)|/)`, 'u');
const QUOTED_UNC_ROOT = new RegExp(`^(\\\\{2})(${UNC_HOST.source}+)(?=\\s|["']|$)`, 'u');

function findPathRoot(value: string, index: number): PathRoot {
  const none: PathRoot = { length: 0, escaped: false, unc: false };
  if (index >= value.length || !PATH_ROOT_START.test(value[index])) return none;
  // A JSON-escaped UNC root is "\\\\host\\" (4 backslashes, host, 2 backslashes);
  // a literal UNC root is "\\host\" (2 backslashes, host, 1 backslash). Requiring
  // a real host name prevents escaped JSON punctuation from becoming a path root.
  const window = value.slice(index, index + 64);
  const escapedUnc = ESCAPED_UNC_ROOT.exec(window);
  if (escapedUnc) {
    return { length: escapedUnc[0].length, escaped: true, unc: true };
  }
  const literalUnc = LITERAL_UNC_ROOT.exec(window);
  if (literalUnc) {
    return { length: literalUnc[0].length, escaped: false, unc: true };
  }
  const quotedUnc = QUOTED_UNC_ROOT.exec(window);
  if (quotedUnc) {
    return { length: quotedUnc[0].length, escaped: false, unc: true };
  }

  const drive = /^([A-Za-z]:)(\\{2}|\/|\\)/u.exec(value.slice(index, index + 8));
  if (drive) {
    const escaped = drive[2] === '\\\\';
    return { length: drive[0].length, escaped, unc: false };
  }
  const home = /^~\/{1,2}/u.exec(value.slice(index, index + 4));
  if (home) return { length: home[0].length, escaped: false, unc: false };
  // A solo slash only starts a Unix path after a non-alphanumeric boundary,
  // so ratios ("1/2") and URLs ("https://") are not mistaken for paths.
  if (value[index] === '/' && (index === 0 || !/[A-Za-z0-9:/]/u.test(value[index - 1]))) {
    return { length: 1, escaped: false, unc: false };
  }
  return none;
}

const SCHEME_AT = /^[A-Za-z][A-Za-z0-9+.-]*:\/\//u;
const SCHEME_SCAN_LIMIT = 64;
const TOKEN_BOUNDARY_BEFORE = /[\s;,"'<>{}\[\](=]/u;

function isUrlSchemeAt(value: string, index: number): boolean {
  if (index > 0 && !TOKEN_BOUNDARY_BEFORE.test(value[index - 1])) return false;
  return SCHEME_AT.test(value.slice(index, index + SCHEME_SCAN_LIMIT));
}

const SPACED_FILENAME_STOP = /^(?:and|or|but|then|for)\b/iu;
const CONNECTOR_FOLLOWER = /^[A-Za-z_][A-Za-z0-9_-]*/u;
const PATH_START_AFTER_CONNECTOR = /^[A-Za-z]:[\\/]|^(?:\\\\|[\\/][A-Za-z0-9_.-]+[\\/])/u;
const PATH_COMPONENT_TAIL = /(?:[\\/]|\.[A-Za-z0-9]{1,8}(?=$|[\\/\s;,}'"`]))/u;

function scanPathEnd(
  value: string,
  start: number,
  root: PathRoot,
  prose: boolean,
  limit = value.length,
): number {
  let index = start + root.length;
  let lastSegmentEnd = index;
  let separators = 0;
  let spaced = false;
  const endLimit = Math.min(value.length, limit);
  while (index < endLimit) {
    const char = value[index];
    if (PATH_STOP.has(char)) return lastSegmentEnd;
    if (char === '\\' || char === '/') {
      // A control escape like "\nobject_type=..." terminates the path; a backslash
      // followed by a letter inside a real directory (\newfolder, \temp, \tom) does not.
      if (char === '\\' && /[ntrbfv0]/u.test(value[index + 1] ?? '')
        && FIELD_START.test(value.slice(index + 2, index + 2 + FIELD_START_WINDOW))) return lastSegmentEnd;
      const next = value[index + 1];
      if (!next || PATH_STOP.has(next) || /\s/iu.test(next)) return lastSegmentEnd;
      if (root.escaped) {
        // Escaped roots may mix "\\", "/", and "\" for the same directory separator.
        if (char === '\\' && next === '\\') {
          index += 2;
        } else if (char === '\\' || char === '/') {
          index += 1;
        } else {
          return lastSegmentEnd;
        }
      } else if (char === '\\' && next === '\\') {
        // An escaped quote, backslash, or slash cannot be part of a plain path.
        if (PATH_STOP.has(value[index + 2] ?? '') || value[index + 2] === '/') return lastSegmentEnd;
        index += 2;
      } else {
        index += 1;
      }
      lastSegmentEnd = index;
      separators += 1;
      continue;
    }
    if (/\s/iu.test(char)) {
      let next = index + 1;
      while (next < endLimit && /\s/iu.test(value[next])) next += 1;
      if (next >= endLimit) return lastSegmentEnd;
      const rest = value.slice(next, next + 64);
      if (FIELD_START.test(rest) || rest[0] === '"' || rest[0] === "'") return lastSegmentEnd;
      if (prose) {
        if (PATH_START_AFTER_CONNECTOR.test(rest)) return lastSegmentEnd;
        const word = /^[A-Za-z_][A-Za-z0-9_-]*/u.exec(rest);
        // A lone "/" or a single path segment followed by prose ("yes / no",
        // "foo /bar continue") is not a Unix path. A capitalized word can start
        // a spaced path component ("Jane Doe/my file.ma").
        if (!root.unc && separators <= 1 && word && !/^[A-Z][a-z]+\b/u.test(rest)) return lastSegmentEnd;
        // A connector ("and", "or", "then", "for") ends the path unless it is
        // part of a spaced file/directory name, e.g. "tom and jerry.ma"
        // or "a and b/scene.ma". A following absolute path is a new path.
        if (word && SPACED_FILENAME_STOP.test(word[0])) {
          let tail = next + word[0].length;
          while (tail < endLimit && /\s/iu.test(value[tail])) tail += 1;
          const afterConnector = value.slice(tail, tail + 64);
          if (PATH_START_AFTER_CONNECTOR.test(afterConnector)) return lastSegmentEnd;
          const piece = CONNECTOR_FOLLOWER.exec(afterConnector);
          if (piece) {
            const pieceEnd = tail + piece[0].length;
            if (PATH_COMPONENT_TAIL.test(value.slice(pieceEnd, pieceEnd + 64))) {
              index = pieceEnd;
              lastSegmentEnd = pieceEnd;
              while (index < endLimit && /\s/iu.test(value[index])) index += 1;
              continue;
            }
          }
          return lastSegmentEnd;
        }
      }
      spaced = true;
      index = next;
      lastSegmentEnd = next;
      continue;
    }
    index += 1;
    lastSegmentEnd = index;
  }
  return lastSegmentEnd;
}

const IN_FIELD_BEFORE = /[A-Za-z_][A-Za-z0-9_.-]*\s*[:=]\s*"?$/u;
const FIELD_START_WINDOW = 64;
const MAX_REDACT_VALUE_CHARS = 8192;
const MAX_PATH_SCAN_CHARS = MAX_REDACT_VALUE_CHARS * 2;

function redactPaths(value: string): string {
  const parts: string[] = [];
  const scanLimit = Math.min(value.length, MAX_PATH_SCAN_CHARS);
  let copied = 0;
  let index = 0;
  const append = (end: number) => {
    if (end > copied) parts.push(value.slice(copied, end));
    copied = end;
  };
  while (index < scanLimit) {
    if (isUrlSchemeAt(value, index)) {
      const schemeEnd = Math.min(value.indexOf('://', index) + 3, scanLimit);
      append(schemeEnd);
      index = schemeEnd;
      continue;
    }
    const root = findPathRoot(value, index);
    if (!root.length || index + root.length > scanLimit) {
      index += 1;
      continue;
    }
    const quoted = index > 0 && value[index - 1] === '"';
    const inField = index > 0 && IN_FIELD_BEFORE.test(
      value.slice(Math.max(0, index - FIELD_START_WINDOW), index),
    );
    const prose = !quoted && !inField;
    const end = scanPathEnd(value, index, root, prose, scanLimit);
    if (end === scanLimit && scanLimit < value.length) {
      // A path that runs past the bounded scan window is unredacted tail data.
      return '[REDACTED]';
    }
    // A lone "/" followed by a prose word ("yes / no", "foo /bar continue")
    // is a separator, not a Unix root, even when preceded by a space. Only
    // single-segment slashes qualify: multi-segment Unix paths ("~/projects/scene.ma")
    // must always be redacted even when followed by a field like "mode=read".
    const slashSegments = (value.slice(index, end).match(/\//gu) ?? []).length;
    if (root.length === 1 && value[index] === '/' && prose && slashSegments <= 1) {
      let after = end;
      while (after < value.length && /\s/iu.test(value[after])) after += 1;
      const rest = value.slice(after, after + FIELD_START_WINDOW);
      const firstWord = /^[A-Za-z_][A-Za-z0-9_-]*/u.exec(rest)?.[0];
      if (firstWord && !PROSE_STOP.test(firstWord) && !/[.:/\\]/u.test(rest.split(/\s/u)[0] ?? '')) {
        append(index + 1);
        index += 1;
        continue;
      }
    }
    append(index);
    parts.push('[REDACTED]');
    copied = end;
    index = end;
  }
  append(scanLimit);
  if (scanLimit < value.length) {
    parts.push('[REDACTED]');
  }
  return parts.join('');
}

function redactSecrets(value: string): string {
  return value
    .replace(/\b([A-Za-z_][A-Za-z0-9_.-]*)\s*[:=]\s*(?:"(?:[^"\\]|\\.)*"|Bearer\s+[^\n,;}]+|[^\s,;}]+)/giu,
      (match, key: string) => SENSITIVE_KEYS.test(key) ? `${key}=[REDACTED]` : match)
    .replace(/(?<![A-Za-z0-9_-])sk-[A-Za-z0-9]{8,}/gu, '[REDACTED]');
}

function redactValue(value: string): string {
  if (value.length > MAX_REDACT_VALUE_CHARS) return '[REDACTED]';
  const withoutJson = redactEscapedJsonTokens(value);
  const withoutBearer = withoutJson.replace(/\bBearer\s+[^\n,;}"']+/giu, 'Bearer [REDACTED]');
  const withoutPaths = redactPaths(withoutBearer);
  return redactSecrets(withoutPaths);
}

function clip(value: string, maxChars: number): string {
  const chars = Array.from(value);
  return chars.length <= maxChars ? value : `${chars.slice(0, maxChars - 1).join('')}...`;
}

function exactIdentifier(value: unknown): string {
  return typeof value === 'string' ? value.trim() : '';
}

export function createApprovalToolContext(): ApprovalToolContext {
  const recent: ApprovalToolUpdate[] = [];
  return {
    remember(event: ApprovalToolUpdate) {
      if (!TOOL_UPDATE_EVENTS.has(event.event_type ?? '')) return;
      if (!isRecord(event.data)) return;
      const runId = exactIdentifier(event.data.run_id);
      if (!runId) return;
      const runCount = recent.filter((entry) => exactIdentifier(entry.data?.run_id) === runId).length;
      if (runCount >= Math.floor(MAX_TOOL_CONTEXT / MAX_TOOL_CONTEXT_RUNS)) {
        for (let i = 0; i < recent.length; i += 1) {
          if (exactIdentifier(recent[i].data?.run_id) === runId) {
            recent.splice(i, 1);
            break;
          }
        }
      }
      recent.push(event);
      if (recent.length > MAX_TOOL_CONTEXT) recent.splice(0, recent.length - MAX_TOOL_CONTEXT);
    },
    snapshot() {
      return [...recent];
    },
    forgetRun(runId: string) {
      const clean = exactIdentifier(runId);
      if (!clean) return;
      for (let i = recent.length - 1; i >= 0; i -= 1) {
        if (exactIdentifier(recent[i].data?.run_id) === clean) recent.splice(i, 1);
      }
    },
    clear() {
      recent.length = 0;
    },
  };
}

function mergeToolCallData(
  base: Record<string, unknown> | undefined,
  next: Record<string, unknown>,
): Record<string, unknown> {
  if (!base) return { ...next };
  const merged: Record<string, unknown> = { ...base, ...next };
  for (const key of ['tool_name', 'title', 'tool_slug', 'tool_call_id', 'call_id', 'tool_id']) {
    const value = cleanText(next[key]) ? next[key] : base[key];
    if (value !== undefined) merged[key] = value;
    else delete merged[key];
  }
  const baseArgs = isRecord(base.arguments) ? base.arguments : isRecord(base.input) ? base.input : undefined;
  const nextArgs = isRecord(next.arguments) ? next.arguments : isRecord(next.input) ? next.input : undefined;
  if (baseArgs || nextArgs) {
    const mergedArgs: Record<string, unknown> = { ...(baseArgs ?? {}), ...(nextArgs ?? {}) };
    // Read the previous inner arguments from baseArgs before nextArgs replaces
    // mergedArgs.arguments, otherwise stepwise updates discard earlier keys.
    const innerBase = isRecord(baseArgs?.arguments) ? baseArgs.arguments : undefined;
    const innerNext = isRecord(nextArgs?.arguments) ? nextArgs.arguments : undefined;
    if (innerBase || innerNext) mergedArgs.arguments = { ...(innerBase ?? {}), ...(innerNext ?? {}) };
    merged.arguments = mergedArgs;
    if ('input' in merged) delete merged.input;
  }
  return merged;
}

function findMatchingToolCall(
  events: ApprovalToolUpdate[],
  callId: string,
  runId?: string | null,
): Record<string, unknown> | undefined {
  const normalizedRunId = exactIdentifier(runId);
  if (!callId || !normalizedRunId) return undefined;
  const matched: { data: Record<string, unknown>; seq: number }[] = [];
  for (const event of events) {
    if (!TOOL_UPDATE_EVENTS.has(event.event_type ?? '')) continue;
    const data: unknown = event.data;
    if (!isRecord(data)) continue;
    if (exactIdentifier(data.run_id) !== normalizedRunId) continue;
    const eventCallId = exactIdentifier(data.tool_call_id ?? data.call_id);
    if (eventCallId !== callId) continue;
    matched.push({ data, seq: typeof event.seq === 'number' ? event.seq : 0 });
  }
  matched.sort((a, b) => a.seq - b.seq);
  let merged: Record<string, unknown> | undefined;
  for (const entry of matched) merged = mergeToolCallData(merged, entry.data);
  return merged;
}

// Generic transport/wrapper names do not identify the requested operation.
const GENERIC_WRAPPER_TOOL = /^(?:mcp__)?dcc-mcp-gateway(?:[._]|__)call$/iu;

function isGenericWrapperName(value: string): boolean {
  return GENERIC_WRAPPER_TOOL.test(value.trim());
}

function extractScopedToolSlug(value: string): string {
  const match = value.match(/\b([A-Za-z][A-Za-z0-9_-]*\.[A-Za-z0-9_.-]+\.[A-Za-z0-9_]+__[A-Za-z0-9_]+)\b/u);
  return match ? match[1] : '';
}

function extractTargetSlug(data: Record<string, unknown>): string {
  const nested = isRecord(data.arguments) ? data.arguments : isRecord(data.input) ? data.input : undefined;
  const candidates = [
    nested?.tool_slug,
    data.tool_slug,
    cleanText(data.title),
    cleanText(data.tool_name),
  ];
  for (const candidate of candidates) {
    const slug = extractScopedToolSlug(cleanText(candidate));
    if (slug) return slug;
  }
  return '';
}

function summarizeArguments(args: unknown, depth = 0): string[] {
  if (!isRecord(args) || depth > 1) return [];
  const summaries: string[] = [];
  for (const [rawKey, value] of Object.entries(args)) {
    if (summaries.length >= MAX_ARGUMENTS) break;
    const key = cleanText(rawKey);
    if (!key || SENSITIVE_KEYS.test(key)) continue;
    if (Array.isArray(value)) {
      summaries.push(`${key}=<${value.length} items>`);
      continue;
    }
    if (isRecord(value)) {
      const nested = depth < 1 ? summarizeArguments(value, depth + 1) : [];
      summaries.push(nested.length ? nested.join(', ') : `${key}=<object>`);
      continue;
    }
    if (typeof value !== 'string' && typeof value !== 'number' && typeof value !== 'boolean') continue;
    const clean = clip(redactValue(String(value)), MAX_ARGUMENT_VALUE_CHARS);
    if (clean) summaries.push(`${key}=${clean}`);
  }
  return summaries;
}

function scopedToolArguments(data: Record<string, unknown>): string[] {
  const record = isRecord(data.arguments) ? data.arguments : isRecord(data.input) ? data.input : undefined;
  if (!record) return [];
  const innerArguments = isRecord(record.arguments) ? record.arguments : undefined;
  if (typeof record.tool_slug === 'string' && innerArguments) {
    return summarizeArguments(innerArguments);
  }
  return summarizeArguments(record);
}

const EXPLICIT_REJECT_KINDS = new Set([
  'reject_once', 'cancel', 'deny', 'decline', 'reject', 'reject_always',
]);
const EXPLICIT_REJECT_IDS = new Set([
  'reject_once', 'reject_always', 'reject', 'cancel', 'deny', 'decline',
]);
const REJECT_VERBS = new Set(['reject', 'cancel', 'deny', 'decline']);
const GRANT_VERBS = new Set(['allow', 'accept', 'approve', 'grant', 'permit']);
const EXPLICIT_PERSISTENT_GRANT_KINDS = new Set([
  'allow_always', 'allow_for_session', 'accept_for_session', 'acceptforsession',
  'allowforsession', 'session', 'permanent', 'persistent',
]);
const EXPLICIT_PERSISTENT_GRANT_IDS = new Set([
  'allow_always', 'allow_for_session', 'accept_for_session', 'acceptforsession',
  'allowforsession', 'session', 'permanent', 'persistent',
]);
const CJK_PERSISTENT_GRANT_LABEL = /(?:始终允许|总是允许|永久允许|本次会话允许|当前会话允许|会话内允许|このセッションで許可|常に許可)/u;
const CJK_REJECT_LABEL = /^(?:拒绝|取消|拒否|キャンセル)/u;

function splitOptionTokens(value: string): string[] {
  return value.split(/[^a-z0-9]+/iu).filter(Boolean);
}

export function isPersistentGrantOption(option: ApprovalOptionSummary): boolean {
  const kind = exactIdentifier(option.kind).toLowerCase();
  if (EXPLICIT_REJECT_KINDS.has(kind)) return false;
  const id = exactIdentifier(option.id).toLowerCase();
  const label = exactIdentifier(option.label).toLowerCase();
  if (EXPLICIT_REJECT_IDS.has(id)) return false;
  const idTokens = splitOptionTokens(id);
  const idHasGrant = idTokens.some((token) => GRANT_VERBS.has(token));
  if (!idHasGrant && idTokens.some((token) => REJECT_VERBS.has(token))) return false;
  if (EXPLICIT_PERSISTENT_GRANT_KINDS.has(kind) || EXPLICIT_PERSISTENT_GRANT_IDS.has(id)) {
    return true;
  }
  const labelTokens = splitOptionTokens(label);
  const labelHasGrant = labelTokens.some((token) => GRANT_VERBS.has(token)) || CJK_PERSISTENT_GRANT_LABEL.test(label);
  if (!kind && !idHasGrant && !labelHasGrant
    && (labelTokens.some((token) => REJECT_VERBS.has(token)) || CJK_REJECT_LABEL.test(label))) {
    return false;
  }
  const normalized = `${id} ${label}`.replace(/[_\-:.]+/gu, ' ');
  return /\b(?:always|forever|persistent|permanent|session)\b/iu.test(normalized)
    || /(?:acceptforsession|allowforsession|for\s+session)/iu.test(normalized)
    || CJK_PERSISTENT_GRANT_LABEL.test(label);
}

export function isRejectApprovalOption(option: ApprovalOptionSummary): boolean {
  const kind = exactIdentifier(option.kind).toLowerCase();
  if (EXPLICIT_REJECT_KINDS.has(kind)) return true;
  if (kind) return false;
  const id = exactIdentifier(option.id).toLowerCase();
  if (EXPLICIT_REJECT_IDS.has(id)) return true;
  const idTokens = splitOptionTokens(id);
  if (idTokens.some((token) => GRANT_VERBS.has(token))) return false;
  if (idTokens.some((token) => REJECT_VERBS.has(token))) return true;
  const label = exactIdentifier(option.label).toLowerCase();
  const labelTokens = splitOptionTokens(label);
  if (labelTokens.some((token) => GRANT_VERBS.has(token)) || CJK_PERSISTENT_GRANT_LABEL.test(label)) {
    return false;
  }
  return labelTokens.some((token) => REJECT_VERBS.has(token)) || CJK_REJECT_LABEL.test(label);
}

function renderDescription(
  title: string,
  detail: string,
  operation: string,
  target: string,
  argumentSummary: string,
  identified: boolean,
  isUnidentifiedTitle: (value: string) => boolean,
  t: ApprovalDescriptionTranslate,
): { title: string; detail: string; identified: boolean; hasResolvedDetail: boolean } {
  const parts = [operation, target, argumentSummary].filter(Boolean);
  const safeDetail = clip(redactValue(detail || parts.join(' · ')), MAX_DETAIL_CHARS);
  // Argument summaries may be shown as context, but they never identify an
  // operation on their own; hidden persistent grants depend on that distinction.
  if (identified) {
    const safeTitle = clip(redactValue(title || parts.join(' · ')), MAX_TITLE_CHARS);
    return {
      title: safeTitle,
      detail: safeDetail,
      identified: true,
      hasResolvedDetail: true,
    };
  }
  const rawSafeTitle = clip(redactValue(title), MAX_TITLE_CHARS);
  if (argumentSummary) {
    if (isUnidentifiedTitle(rawSafeTitle)) {
      return {
        title: t('approval.unidentifiedTitle', 'Unidentified runtime action'),
        detail: safeDetail,
        identified: false,
        hasResolvedDetail: true,
      };
    }
    return {
      title: t('approval.unidentifiedTitle', 'Unidentified runtime action'),
      detail: clip(redactValue([rawSafeTitle, detail || parts.join(' · ')].filter(Boolean).join(' · ')), MAX_DETAIL_CHARS),
      identified: false,
      hasResolvedDetail: true,
    };
  }
  if (isUnidentifiedTitle(rawSafeTitle)) {
    return {
      title: t('approval.unidentifiedTitle', 'Unidentified runtime action'),
      detail: safeDetail || t('approval.unidentifiedDetail', 'The runtime did not identify the requested operation, target, or arguments.'),
      identified: false,
      hasResolvedDetail: false,
    };
  }
  return {
    title: rawSafeTitle,
    detail: safeDetail,
    identified: false,
    hasResolvedDetail: true,
  };
}

export interface ApprovalSnapshotDescriptionFields {
  approval_id: string;
  title: string;
  detail: string;
  run_id: string;
  call_id?: string;
  session_id?: string;
  unidentified_gateway?: boolean;
  native_command_identified?: boolean;
  approval_kind?: string;
  command_execution?: CommandExecutionApprovalIdentity;
}

export function mergeApprovalSnapshotDescriptions<T extends ApprovalSnapshotDescriptionFields>(
  snapshots: T[],
  current: T[],
  t: ApprovalDescriptionTranslate = (_key, fallback) => fallback,
): T[] {
  const unidentifiedTitle = cleanText(t('approval.unidentifiedTitle', 'Unidentified runtime action'));
  const unidentifiedDetail = t('approval.unidentifiedDetail', 'The runtime did not identify the requested operation, target, or arguments.');
  const unidentifiedCommandDetail = t('approval.unidentifiedCommandDetail', 'Command identity is unavailable. Reject this request or stop the run, then inspect the runtime trace.');
  return snapshots.map((approval) => {
    if (approval.unidentified_gateway || isGatewayApprovalTitle(cleanText(approval.title))) return approval;
    const local = current.find(item => item.approval_id === approval.approval_id &&
      item.run_id === approval.run_id && item.session_id === approval.session_id &&
      (!approval.call_id || item.call_id === approval.call_id));
    if (!local) return approval;
    const snapshotTitle = cleanText(approval.title);
    const localTitle = cleanText(local.title);
    const localIsUnidentified = isGenericApprovalTitle(localTitle)
      || (Boolean(unidentifiedTitle) && localTitle === unidentifiedTitle)
      || local.detail === unidentifiedDetail
      || local.detail === unidentifiedCommandDetail;
    const keepLocal = local.detail.length > 0 && !localIsUnidentified
      && ((!approval.detail && !isGenericApprovalTitle(snapshotTitle)) || isGenericApprovalTitle(snapshotTitle));
    return {
      ...approval,
      title: keepLocal ? local.title : approval.title,
      detail: keepLocal ? local.detail : approval.detail,
      ...(keepLocal
        ? {
          ...(local.native_command_identified !== undefined
            ? { native_command_identified: local.native_command_identified }
            : {}),
          ...(!approval.approval_kind && local.approval_kind ? { approval_kind: local.approval_kind } : {}),
          ...(!approval.command_execution && local.command_execution ? { command_execution: local.command_execution } : {}),
        }
        : {}),
      ...(approval.call_id ? {} : local.call_id ? { call_id: local.call_id } : {}),
    };
  });
}

export function resolveApprovalDescription(
  input: ApprovalDescriptionInput,
  options: ApprovalOptionSummary[] = [],
): ApprovalDescription {
  const t: ApprovalDescriptionTranslate = input.t ?? ((_key, fallback) => fallback);
  const localizedUnidentifiedTitle = cleanText(t('approval.unidentifiedTitle', 'Unidentified runtime action'));
  const isUnidentifiedTitle = (value: string) =>
    !value || isGenericApprovalTitle(value)
    || (Boolean(localizedUnidentifiedTitle) && value === localizedUnidentifiedTitle);
  const rawTitle = cleanText(input.title);
  if (isNativeCommandApprovalContext({
    title: rawTitle,
    detail: input.detail,
    approvalKind: input.approvalKind,
    commandExecution: input.commandExecution,
    t,
  })) {
    // Legacy command labels and cwd/reason text are presentation, not action identity.
    // Accept either CueMesh's typed command_execution identity tuple or an exact
    // session/run/item typed native command receipt. Never conflate
    // command_execution.approval_id with the outer decision approval_id.
    const cmdExec = parseCommandExecutionIdentity(input.commandExecution);
    const cmdExecSource = cmdExec?.identity_source?.toLowerCase() ?? '';
    const cmdExecCommand = cleanText(cmdExec?.command);
    const cmdExecHasTuple = Boolean(cmdExec?.thread_id && cmdExec?.turn_id && cmdExec?.item_id);
    const cmdExecIdentified = input.identified !== false
      && cmdExecHasTuple
      && VALID_COMMAND_IDENTITY_SOURCES.has(cmdExecSource)
      && Boolean(cmdExecCommand)
      && cmdExecCommand !== 'commandExecution';
    const cmdExecExplicitlyUnidentified = Boolean(cmdExec)
      && (!cmdExecHasTuple || (Boolean(cmdExecSource) && !VALID_COMMAND_IDENTITY_SOURCES.has(cmdExecSource)));

    const callId = exactIdentifier(input.callId) || exactIdentifier(cmdExec?.item_id);
    const runId = exactIdentifier(input.runId);
    const sessionId = exactIdentifier(input.sessionId);
    const latest = !cmdExecExplicitlyUnidentified && callId && runId && sessionId ? (input.events ?? [])
      .filter(event => TOOL_UPDATE_EVENTS.has(event.event_type ?? '')
        && (event.session_id ?? event.data?.session_id) === sessionId
        && (!event.session_id || !event.data?.session_id || event.session_id === event.data.session_id)
        && event.data?.run_id === runId && event.data?.tool_id === callId)
      .sort((a, b) => (b.seq ?? 0) - (a.seq ?? 0))[0] : undefined;
    const receipt = parseCommandReceipt(latest?.data?.command_receipt);
    const receiptCommand = cleanText(latest?.data?.tool_name);
    const receiptIdentified = input.identified !== false && !cmdExecExplicitlyUnidentified
      && !!receipt && receipt.command_id === callId
      && receipt.run_id === runId && receipt.runtime === 'codex-app-server' && receipt.state === 'running'
      && latest?.data?.kind === 'commandExecution' && latest.data.tool_transport === 'native'
      && !!receiptCommand && receiptCommand !== 'commandExecution';
    const commandPrefix = /^run command:\s*/iu;
    const preResolvedCommand = commandPrefix.test(rawTitle) ? cleanText(rawTitle.replace(commandPrefix, '')) : '';
    const preResolvedIdentified = input.identified !== false
      && !cmdExecExplicitlyUnidentified
      && input.nativeCommandIdentified === true
      && preResolvedCommand.length > 0;
    const identified = cmdExecIdentified || receiptIdentified || preResolvedIdentified;
    const resolvedCommand = cmdExecIdentified
      ? cmdExecCommand
      : receiptIdentified
        ? receiptCommand
        : preResolvedCommand;
    const network = cmdExecIdentified && cmdExec?.network_target ? cmdExec.network_target + '\n' : '';
    const shownCommand = preResolvedIdentified && !cmdExecIdentified && !receiptIdentified
      ? cleanText(input.detail) || resolvedCommand : resolvedCommand;
    // No persistent grant can be derived from a display command, identity metadata, or receipt.
    return {
      title: identified
        ? 'Run command: ' + clip(redactValue(resolvedCommand), MAX_TITLE_CHARS - 13)
        : t('approval.unidentifiedTitle', 'Unidentified runtime action'),
      detail: identified
        ? clip(network + redactValue(shownCommand), MAX_DETAIL_CHARS)
        : t('approval.unidentifiedCommandDetail', 'Command identity is unavailable. Reject this request or stop the run, then inspect the runtime trace.'),
      identified,
      hasResolvedDetail: identified,
      persistentGrantRecommended: false,
    };
  }
  if (isGatewayApprovalTitle(rawTitle)) {
    const matched = linkedGatewayOperation({ ...input, title: rawTitle });
    const description = renderDescription(
      matched?.title ?? '', matched?.detail ?? '', '', '', '', !!matched, isUnidentifiedTitle, t,
    );
    return { ...description, persistentGrantRecommended: false };
  }
  const rawDetail = cleanText(input.detail);
  const explicitlyUnidentified = input.identified === false;
  const rawIdentified = !explicitlyUnidentified && Boolean(
    (input.identified === true ? (rawTitle || rawDetail) : (rawTitle && rawDetail))
    && !isUnidentifiedTitle(rawTitle),
  );
  const generic = !rawIdentified;
  const callId = exactIdentifier(input.callId);
  const toolCall = generic && callId
    ? findMatchingToolCall(input.events ?? [], callId, input.runId)
    : undefined;

  let operation = '';
  let target = '';
  let argumentSummary = '';
  let title = rawTitle;
  let detail = rawDetail;

  if (toolCall) {
    const toolName = cleanText(toolCall.tool_name);
    const toolTitle = cleanText(toolCall.title);
    target = extractTargetSlug(toolCall);
    operation = toolName && toolName !== toolTitle ? toolName : toolTitle || toolName;
    if (operation && (isGenericWrapperName(operation) || isUnidentifiedTitle(operation))) operation = '';
    if (operation && target && operation.includes(target)) operation = '';
    const args = scopedToolArguments(toolCall);
    argumentSummary = args.length ? `args: ${args.join(', ')}` : '';
    if (isUnidentifiedTitle(title) && (operation || target)) title = operation || target;
    detail = [operation, target, argumentSummary].filter(Boolean).join(' · ');
  }

  const identified = !explicitlyUnidentified && (rawIdentified || Boolean(operation || target) || input.identified === true);
  const rendered = renderDescription(title, detail, operation, target, argumentSummary, identified, isUnidentifiedTitle, t);
  return {
    ...rendered,
    identified,
    persistentGrantRecommended: identified && options.some(isPersistentGrantOption),
  };
}
