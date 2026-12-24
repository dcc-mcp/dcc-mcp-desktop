import { spawn, spawnSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from 'node:path';
import { StringDecoder } from 'node:string_decoder';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';

const SCRIPT_PATH = fileURLToPath(import.meta.url);
const REPOSITORY_ROOT = resolve(dirname(SCRIPT_PATH), '..', '..');
const DEFAULT_CUEMESH = resolve(
  REPOSITORY_ROOT,
  '.cargo-target-msvc',
  'runnable-preview',
  'personal-agent-composer-20261201',
  'DCC-MCP-Desktop-0.1.1-win64-preview',
  'cuemesh.exe',
);
const TEMP_PREFIX = 'dcc-desktop-codebuddy-acp-diagnostic-';
const DEFAULT_TIMEOUT_MS = 150_000;
const MAX_IDENTIFIER_LENGTH = 128;
const MAX_HOOK_SIGNALS = 32;

// These are fixed, non-sensitive fixtures. They are sent to CodeBuddy but are
// deliberately excluded from diagnostics, console output, and persisted files.
const SCENARIOS = Object.freeze([
  Object.freeze({
    id: 'basic-reply',
    prompt: 'Reply with exactly CODEBUDDY_ACP_DIAG_OK. Do not call tools or modify files.',
  }),
  Object.freeze({
    id: 'dcc-inventory',
    prompt: 'List the currently available DCC instances. Do not start, stop, or modify anything.',
  }),
]);

const HOOK_FIELD_MAP = Object.freeze({
  hook: 'hookEvent',
  hookName: 'hookEvent',
  hookEvent: 'hookEvent',
  hook_event: 'hookEvent',
  event: 'hookEvent',
  eventType: 'hookEvent',
  event_type: 'hookEvent',
  status: 'status',
  state: 'status',
  exitCode: 'exitCode',
  exit_code: 'exitCode',
  blocking: 'blocking',
  isBlocking: 'blocking',
  blocked: 'blocking',
  continue: 'continue',
  shouldContinue: 'continue',
});

const HOOK_NAME_PATTERN = /^(?:PreToolUse|PostToolUse|UserPromptSubmit|SessionStart|SessionEnd|Stop|Notification)$/i;
const SAFE_TOKEN_PATTERN = /^[A-Za-z0-9_.:/-]{1,128}$/;
const SAFE_SHORT_VALUE_PATTERN = /^[A-Za-z0-9_.:-]{1,96}$/;

class SafeDiagnosticError extends Error {
  constructor(code, details = {}) {
    super(code);
    this.name = 'SafeDiagnosticError';
    this.code = code;
    this.details = details;
  }
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function safeIdentifier(value) {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return String(value);
  }
  if (typeof value === 'string' && value.length > 0 && value.length <= MAX_IDENTIFIER_LENGTH
    && SAFE_TOKEN_PATTERN.test(value)) {
    return value;
  }
  if (value === undefined || value === null) return null;
  const digest = createHash('sha256').update(String(value)).digest('hex').slice(0, 16);
  return 'sha256:' + digest;
}

function safeMethod(value) {
  return typeof value === 'string' && value.length <= MAX_IDENTIFIER_LENGTH
    && /^[A-Za-z0-9_./:-]+$/.test(value)
    ? value
    : null;
}

function safeShortValue(value) {
  return typeof value === 'string' && SAFE_SHORT_VALUE_PATTERN.test(value) ? value : null;
}

function collectStrings(value, output, depth = 0) {
  if (depth > 12 || output.length >= 64) return;
  if (typeof value === 'string') {
    output.push(value);
    return;
  }
  if (Array.isArray(value)) {
    value.forEach((item) => collectStrings(item, output, depth + 1));
    return;
  }
  if (isPlainObject(value)) {
    Object.values(value).forEach((item) => collectStrings(item, output, depth + 1));
  }
}

export function classifyFailure(value) {
  const source = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  if (/UserPromptSubmit\s+hook\s+blocked|hook\s+blocked\s+the\s+prompt/i.test(source)) {
    return 'user-prompt-submit-hook-blocked';
  }
  if (/cancel(?:led|ed)|denied|permission|authori[sz]ation|login|authenticate/i.test(source)) {
    return 'authorization-or-permission-denied';
  }
  if (/timed?\s*out|timeout/i.test(source)) {
    return 'timeout';
  }
  if (/session\s+is\s+not\s+connected|ACP\s+process|closed\s+stdout|spawn|ENOENT/i.test(source)) {
    return 'acp-runtime-unavailable';
  }
  return 'provider-error';
}

function protocolType(message) {
  if (!isPlainObject(message)) return 'non-object-json';
  if (typeof message.method === 'string') {
    return Object.hasOwn(message, 'id') ? 'request' : 'notification';
  }
  if (Object.hasOwn(message, 'error')) return 'error-response';
  if (Object.hasOwn(message, 'result')) return 'success-response';
  return 'jsonrpc-unknown';
}

function objectLooksLikeHook(value) {
  if (!isPlainObject(value)) return false;
  for (const [key, field] of Object.entries(value)) {
    if (/hook/i.test(key)) return true;
    if ((key === 'event' || key === 'eventType' || key === 'event_type'
      || key === 'type' || key === 'sessionUpdate')
      && typeof field === 'string'
      && (HOOK_NAME_PATTERN.test(field) || /hook/i.test(field))) {
      return true;
    }
  }
  return false;
}

function sanitizeHookField(field, value) {
  if (field === 'exitCode') {
    return Number.isSafeInteger(value) ? value : null;
  }
  if (field === 'blocking' || field === 'continue') {
    return typeof value === 'boolean' ? value : null;
  }
  return safeShortValue(value);
}

export function extractHookSignals(value) {
  const signals = [];

  function visit(node, hookContext = false, depth = 0) {
    if (depth > 32 || signals.length >= MAX_HOOK_SIGNALS) return;
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, hookContext, depth + 1));
      return;
    }
    if (!isPlainObject(node)) return;

    const context = hookContext || objectLooksLikeHook(node);
    if (context) {
      const signal = {};
      for (const [key, value] of Object.entries(node)) {
        const field = HOOK_FIELD_MAP[key];
        if (!field || Object.hasOwn(signal, field)) continue;
        const sanitized = sanitizeHookField(field, value);
        if (sanitized !== null) signal[field] = sanitized;
      }
      if (Object.keys(signal).length > 0) {
        const encoded = JSON.stringify(signal);
        if (!signals.some((item) => JSON.stringify(item) === encoded)) {
          signals.push(signal);
        }
      }
    }

    for (const [key, child] of Object.entries(node)) {
      visit(child, context || /hook/i.test(key), depth + 1);
    }
  }

  visit(value);
  return signals;
}

function extractRunIds(value) {
  const ids = [];
  const seen = new Set();

  function add(raw) {
    if (typeof raw !== 'string' && typeof raw !== 'number') return;
    const id = safeIdentifier(raw);
    if (id && !seen.has(id) && ids.length < 16) {
      seen.add(id);
      ids.push(id);
    }
  }

  function visit(node, depth = 0) {
    if (depth > 20 || ids.length >= 16) return;
    if (Array.isArray(node)) {
      node.forEach((item) => visit(item, depth + 1));
      return;
    }
    if (!isPlainObject(node)) return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'run_id' || key === 'runId' || key === 'runID') add(child);
      visit(child, depth + 1);
    }
  }

  visit(value);
  return ids;
}

function failureKindFromMessage(message) {
  if (!isPlainObject(message) || !Object.hasOwn(message, 'error')) return null;
  const strings = [];
  collectStrings(message.error, strings);
  return strings.length > 0 ? classifyFailure(strings.join(' ')) : null;
}

function permissionOutcome(message) {
  const outcome = message?.result?.outcome?.outcome;
  return safeShortValue(outcome);
}

export function extractJsonRpcMetadata(direction, message, at = new Date().toISOString()) {
  const metadata = {
    at,
    direction,
    type: protocolType(message),
  };
  if (!isPlainObject(message)) return metadata;

  const method = safeMethod(message.method);
  if (method) metadata.method = method;

  const messageId = safeIdentifier(message.id);
  if (messageId) metadata.messageId = messageId;

  const updateType = safeShortValue(message?.params?.update?.sessionUpdate);
  if (updateType) metadata.protocolEvent = updateType;

  const runIds = extractRunIds(message);
  if (runIds.length > 0) metadata.runIds = runIds;

  const failureKind = failureKindFromMessage(message);
  if (failureKind) metadata.failureKind = failureKind;

  const outcome = permissionOutcome(message);
  if (outcome) metadata.permissionOutcome = outcome;

  const hookSignals = extractHookSignals(message);
  if (hookSignals.length > 0) metadata.hookSignals = hookSignals;
  return metadata;
}

function createMetadataInspector(record) {
  const activePromptIds = [];
  const pendingAgentRequests = new Map();

  function latestPromptId() {
    return activePromptIds.length > 0 ? activePromptIds[activePromptIds.length - 1] : null;
  }

  function observe(direction, message) {
    const at = new Date().toISOString();
    const metadata = extractJsonRpcMetadata(direction, message, at);
    const id = metadata.messageId ?? null;
    const method = metadata.method ?? null;

    if (direction === 'client-to-agent' && method === 'session/prompt' && id) {
      activePromptIds.push(id);
      metadata.correlatedPromptId = id;
    } else if (direction === 'agent-to-client') {
      const correlatedPromptId = latestPromptId();
      if (correlatedPromptId && correlatedPromptId !== id) {
        metadata.correlatedPromptId = correlatedPromptId;
      }
      if (method === 'session/request_permission' && id) {
        pendingAgentRequests.set(id, method);
      }
      if (metadata.type.endsWith('response') && id && activePromptIds.includes(id)) {
        const index = activePromptIds.lastIndexOf(id);
        activePromptIds.splice(index, 1);
      }
    } else if (direction === 'client-to-agent' && metadata.type.endsWith('response') && id) {
      const responseTo = pendingAgentRequests.get(id);
      if (responseTo) {
        metadata.responseTo = responseTo;
        pendingAgentRequests.delete(id);
      }
    }

    record(metadata);
  }

  function invalidLine(direction, bytes) {
    record({
      at: new Date().toISOString(),
      direction,
      type: 'invalid-json-line',
      bytes,
    });
  }

  return { observe, invalidLine };
}

function createLineObserver(direction, inspector) {
  const decoder = new StringDecoder('utf8');
  let pending = '';

  function parse(line) {
    const trimmed = line.trim();
    if (!trimmed) return;
    try {
      inspector.observe(direction, JSON.parse(trimmed));
    } catch {
      inspector.invalidLine(direction, Buffer.byteLength(trimmed));
    }
  }

  return {
    push(chunk) {
      pending += decoder.write(chunk);
      let newline = pending.indexOf('\n');
      while (newline >= 0) {
        parse(pending.slice(0, newline));
        pending = pending.slice(newline + 1);
        newline = pending.indexOf('\n');
      }
    },
    end() {
      pending += decoder.end();
      if (pending) parse(pending);
      pending = '';
    },
  };
}

class MetadataRecorder {
  constructor(file) {
    this.file = file;
  }

  record(value) {
    appendFileSync(this.file, JSON.stringify(value) + '\n', {
      encoding: 'utf8',
      mode: 0o600,
      flag: 'a',
    });
  }
}

function sensitiveEnvironmentKey(name) {
  const upper = name.toUpperCase();
  if (upper === 'CUEMESH_TOKEN' || upper === 'DCC_MCP_DESKTOP_CUEMESH_TOKEN') return true;
  return upper.startsWith('CUEMESH_')
    && /(?:TOKEN|SECRET|PASSWORD|CREDENTIAL|API_KEY)$/.test(upper);
}

function backendEnvironment() {
  return Object.fromEntries(
    Object.entries(process.env).filter(([name]) => !sensitiveEnvironmentKey(name)),
  );
}

function waitForChildExit(child) {
  if (child.exitCode !== null || child.signalCode !== null) {
    return Promise.resolve({ code: child.exitCode, signal: child.signalCode });
  }
  return new Promise((resolveExit) => {
    child.once('exit', (code, signal) => resolveExit({ code, signal }));
  });
}

async function runProxy(options) {
  const diagnosticDir = resolve(options.diagnosticDir);
  mkdirSync(diagnosticDir, { recursive: true });
  const file = join(
    diagnosticDir,
    'proxy-' + randomBytes(12).toString('hex') + '.jsonl',
  );
  const recorder = new MetadataRecorder(file);
  const inspector = createMetadataInspector((entry) => recorder.record(entry));
  const inputObserver = createLineObserver('client-to-agent', inspector);
  const outputObserver = createLineObserver('agent-to-client', inspector);

  recorder.record({ at: new Date().toISOString(), type: 'proxy-start' });

  let child;
  try {
    child = spawn(options.command, options.args, {
      cwd: options.cwd,
      env: backendEnvironment(),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch {
    recorder.record({
      at: new Date().toISOString(),
      type: 'proxy-error',
      status: 'spawn-failed',
    });
    return 1;
  }

  child.once('error', () => {
    recorder.record({
      at: new Date().toISOString(),
      type: 'proxy-error',
      status: 'spawn-failed',
    });
  });

  let stderrBytes = 0;
  child.stderr.on('data', (chunk) => {
    stderrBytes += chunk.length;
  });

  process.stdin.on('data', (chunk) => {
    inputObserver.push(chunk);
    if (!child.stdin.destroyed && !child.stdin.write(chunk)) {
      process.stdin.pause();
    }
  });
  child.stdin.on('drain', () => process.stdin.resume());
  child.stdin.on('error', () => {
    recorder.record({
      at: new Date().toISOString(),
      type: 'proxy-error',
      status: 'stdin-closed',
    });
  });
  process.stdin.once('end', () => {
    inputObserver.end();
    if (!child.stdin.destroyed) child.stdin.end();
    const exitWatchdog = setTimeout(() => {
      if (child.exitCode === null && child.signalCode === null) child.kill();
    }, 3_000);
    exitWatchdog.unref();
  });

  child.stdout.on('data', (chunk) => {
    outputObserver.push(chunk);
    if (!process.stdout.write(chunk)) child.stdout.pause();
  });
  process.stdout.on('drain', () => child.stdout.resume());

  const forwardSignal = (signal) => {
    recorder.record({
      at: new Date().toISOString(),
      type: 'proxy-signal',
      status: signal.toLowerCase(),
    });
    if (!child.killed) child.kill(signal);
  };
  process.once('SIGINT', () => forwardSignal('SIGINT'));
  process.once('SIGTERM', () => forwardSignal('SIGTERM'));
  process.once('SIGHUP', () => forwardSignal('SIGHUP'));

  const result = await waitForChildExit(child);
  outputObserver.end();
  inputObserver.end();
  recorder.record({
    at: new Date().toISOString(),
    type: 'backend-exit',
    status: result.code === 0 ? 'success' : 'error',
    exitCode: Number.isInteger(result.code) ? result.code : null,
    signal: safeMethod(result.signal),
    stderrBytes,
  });
  process.stdout.end();
  return Number.isInteger(result.code) ? result.code : 1;
}

function parseOptions(argv) {
  const options = {
    cuemesh: DEFAULT_CUEMESH,
    workspace: REPOSITORY_ROOT,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    keepArtifacts: false,
    help: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === '--help' || argument === '-h') {
      options.help = true;
      continue;
    }
    if (argument === '--keep-artifacts') {
      options.keepArtifacts = true;
      continue;
    }
    if (argument === '--cuemesh' || argument === '--workspace' || argument === '--timeout-ms') {
      const value = argv[index + 1];
      if (!value) throw new SafeDiagnosticError('missing-option-value');
      index += 1;
      if (argument === '--cuemesh') options.cuemesh = resolve(value);
      if (argument === '--workspace') options.workspace = resolve(value);
      if (argument === '--timeout-ms') {
        const timeoutMs = Number(value);
        if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10_000) {
          throw new SafeDiagnosticError('invalid-timeout');
        }
        options.timeoutMs = timeoutMs;
      }
      continue;
    }
    throw new SafeDiagnosticError('unknown-argument');
  }

  return options;
}

function parseProxyOptions(argv) {
  const proxyIndex = argv.indexOf('--proxy');
  const separatorIndex = argv.indexOf('--');
  const diagnosticIndex = argv.indexOf('--diagnostic-dir');
  if (proxyIndex < 0 || separatorIndex < 0 || diagnosticIndex < 0) {
    throw new SafeDiagnosticError('invalid-proxy-arguments');
  }
  const diagnosticDir = argv[diagnosticIndex + 1];
  const command = argv[separatorIndex + 1];
  const args = argv.slice(separatorIndex + 2);
  if (!diagnosticDir || !command) throw new SafeDiagnosticError('invalid-proxy-arguments');
  return {
    diagnosticDir,
    command,
    args,
    cwd: process.cwd(),
  };
}

function printUsage() {
  process.stdout.write('Usage: node scripts/tests/codebuddy-acp-diagnostic.mjs [options]\n');
  process.stdout.write('Options: --cuemesh <path> --workspace <path> --timeout-ms <ms> --keep-artifacts\n');
}

function resolveCodeBuddyInvocation() {
  const nodeRoot = dirname(process.execPath);
  const candidates = [
    join(nodeRoot, 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'),
    join('C:\\Program Files\\nodejs', 'node_modules', '@tencent-ai', 'codebuddy-code', 'bin', 'codebuddy'),
  ];
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return { command: process.execPath, args: [candidate, '--acp'] };
    }
  }

  const discovered = spawnSync('where.exe', ['codebuddy'], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (discovered.status === 0 && typeof discovered.stdout === 'string') {
    const paths = discovered.stdout.split(/\r?\n/).map((item) => item.trim()).filter(Boolean);
    const executable = paths.find((item) => /\.exe$/i.test(item));
    if (executable) return { command: executable, args: ['--acp'] };
    for (const candidate of paths) {
      const packageEntry = resolve(
        dirname(candidate),
        'node_modules',
        '@tencent-ai',
        'codebuddy-code',
        'bin',
        'codebuddy',
      );
      if (existsSync(packageEntry)) {
        return { command: process.execPath, args: [packageEntry, '--acp'] };
      }
    }
  }
  throw new SafeDiagnosticError('codebuddy-entry-not-found');
}

function yamlArray(values) {
  return '[' + values.map((value) => JSON.stringify(value)).join(', ') + ']';
}

function writeManifest(path, proxyInvocation) {
  const manifest = [
    'apiVersion: cuemesh.dev/v1',
    'kind: Team',
    'metadata:',
    '  manifest: codebuddy-acp-diagnostic',
    'agents:',
    '  - id: codebuddy',
    '    type: workbuddy',
    '    name: CodeBuddy',
    '    provider: workbuddy',
    '    description: Isolated CodeBuddy ACP diagnostic proxy',
    '    entrypoints:',
    '      acp:',
    '        command: ' + yamlArray([proxyInvocation.command, ...proxyInvocation.args]),
    '        cwd: env:CUEMESH_WORKSPACE',
    '        delegation_parent: true',
    '        delegation_target: true',
    '    capabilities:',
    '      sessions: supported',
    '      acp: supported',
    '',
  ].join('\n');
  appendFileSync(path, manifest, { encoding: 'utf8', mode: 0o600 });
}

function isolatedEnvironment(root, manifests, workspace, token) {
  const environment = {};
  for (const [name, value] of Object.entries(process.env)) {
    const upper = name.toUpperCase();
    if (upper.startsWith('CUEMESH_')
      || upper === 'DCC_MCP_DESKTOP_CUEMESH_TOKEN') {
      continue;
    }
    environment[name] = value;
  }
  return {
    ...environment,
    CUEMESH_HOME: root,
    CUEMESH_DIR: manifests,
    CUEMESH_WORKSPACE: workspace,
    CUEMESH_DATABASE_URL: join(root, 'cuemesh.db'),
    CUEMESH_TOKEN: token,
    CUEMESH_AUTO_UPGRADE: 'off',
  };
}

async function waitForEndpoint(file, service, timeoutMs) {
  const deadline = Date.now() + Math.min(timeoutMs, 30_000);
  while (Date.now() < deadline) {
    if (service.exitCode !== null || service.signalCode !== null) {
      throw new SafeDiagnosticError('cuemesh-exited-before-listening', {
        exitCode: service.exitCode,
        signal: safeMethod(service.signalCode),
      });
    }
    if (existsSync(file)) {
      try {
        const endpoint = JSON.parse(readFileSync(file, 'utf8'));
        if (Number.isInteger(endpoint.pid) && endpoint.pid === service.pid
          && typeof endpoint.bind === 'string') {
          return endpoint;
        }
      } catch {
        // The service can be updating the endpoint file while it starts.
      }
    }
    await delay(150);
  }
  throw new SafeDiagnosticError('cuemesh-listener-timeout');
}

async function stopOwnedProcessTree(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  const pid = child.pid;
  if (!Number.isSafeInteger(pid) || pid <= 0) return;

  const exit = waitForChildExit(child);
  child.kill('SIGTERM');
  await Promise.race([exit, delay(5_000)]);
  if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
  await Promise.race([exit, delay(2_000)]);
  if (child.exitCode === null && child.signalCode === null) {
    throw new SafeDiagnosticError('test-process-cleanup-timeout');
  }
  // Give proxy children time to observe EOF and close their inherited pipes.
  await delay(500);
}

async function apiCall(base, token, path, options = {}) {
  let response;
  try {
    response = await fetch(base + path, {
      method: options.method || 'GET',
      headers: {
        Authorization: 'Bearer ' + token,
        ...(options.body ? { 'Content-Type': 'application/json' } : {}),
      },
      body: options.body ? JSON.stringify(options.body) : undefined,
    });
  } catch {
    throw new SafeDiagnosticError('cuemesh-request-failed');
  }

  const text = await response.text();
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new SafeDiagnosticError('cuemesh-invalid-json');
  }
  if (!response.ok) {
    throw new SafeDiagnosticError('cuemesh-http-error', {
      status: response.status,
      failureKind: classifyFailure(text),
    });
  }
  return payload;
}

async function createSession(base, token) {
  const session = await apiCall(base, token, '/sessions', {
    method: 'POST',
    body: { agent_id: 'codebuddy' },
  });
  const sessionId = typeof session.id === 'string' ? session.id : null;
  if (!sessionId) throw new SafeDiagnosticError('session-id-missing');
  return sessionId;
}

function deduplicateMetadata(items) {
  const seen = new Set();
  return items.filter((item) => {
    const key = JSON.stringify(item);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function correlatedEntries(entries, runId) {
  const prefix = 'cuemesh-' + runId + '-';
  return entries.filter((entry) => (
    (typeof entry.messageId === 'string' && entry.messageId.startsWith(prefix))
    || (typeof entry.correlatedPromptId === 'string'
      && entry.correlatedPromptId.startsWith(prefix))
    || (Array.isArray(entry.runIds) && entry.runIds.includes(runId))
  ));
}

async function runScenario(base, token, scenario, options, readEntries) {
  const startedAt = Date.now();
  const sessionId = await createSession(base, token);
  const created = await apiCall(base, token, '/sessions/' + encodeURIComponent(sessionId) + '/runs', {
    method: 'POST',
    body: { content: scenario.prompt },
  });
  const runId = typeof created.id === 'string' ? created.id : null;
  if (!runId) throw new SafeDiagnosticError('run-id-missing');

  const transitions = [];
  let lastStatus = null;
  let runErrorKind = null;
  const deadline = Date.now() + options.timeoutMs;
  while (Date.now() < deadline) {
    const run = await apiCall(base, token, '/runs/' + encodeURIComponent(runId));
    const status = safeShortValue(run.status) || 'unknown';
    if (status !== lastStatus) {
      transitions.push({ at: new Date().toISOString(), status });
      lastStatus = status;
    }
    if (typeof run.error === 'string' && run.error.length > 0) {
      runErrorKind = classifyFailure(run.error);
    }
    if (status === 'completed' || status === 'failed' || status === 'cancelled') break;
    await delay(300);
  }

  let events = [];
  try {
    const result = await apiCall(
      base,
      token,
      '/sessions/' + encodeURIComponent(sessionId) + '/events.json?after=-1',
    );
    events = Array.isArray(result.events) ? result.events : [];
  } catch (error) {
    if (!(error instanceof SafeDiagnosticError)) throw error;
  }

  let messages = [];
  try {
    const result = await apiCall(
      base,
      token,
      '/sessions/' + encodeURIComponent(sessionId) + '/messages',
    );
    messages = Array.isArray(result.messages) ? result.messages : [];
  } catch (error) {
    if (!(error instanceof SafeDiagnosticError)) throw error;
  }

  const entries = correlatedEntries(readEntries(), runId);
  const eventTypes = {};
  const eventHookSignals = [];
  let eventFailureKind = null;
  for (const event of events) {
    const type = safeShortValue(event.event_type) || 'unknown';
    const eventRunId = event?.data?.run_id;
    if (eventRunId !== undefined && eventRunId !== runId) continue;
    eventTypes[type] = (eventTypes[type] ?? 0) + 1;
    if (typeof event?.data?.error === 'string') {
      eventFailureKind = classifyFailure(event.data.error);
    }
    eventHookSignals.push(...extractHookSignals(event?.data));
  }

  const proxyHookSignals = [];
  let permissionRequests = 0;
  let permissionResponses = 0;
  let cancelledPermissions = 0;
  let proxyFailureKind = null;
  for (const entry of entries) {
    if (entry.method === 'session/request_permission') permissionRequests += 1;
    if (entry.responseTo === 'session/request_permission') {
      permissionResponses += 1;
      if (entry.permissionOutcome === 'cancelled') cancelledPermissions += 1;
    }
    if (entry.failureKind) proxyFailureKind = entry.failureKind;
    if (Array.isArray(entry.hookSignals)) proxyHookSignals.push(...entry.hookSignals);
  }

  const userMessageCount = messages.filter((message) => message.role === 'user').length;
  const assistantMessageCount = messages.filter((message) => message.role === 'assistant').length;
  const promptDeltaCount = events.filter((event) => (
    event.event_type === 'prompt.delta'
    && (event?.data?.run_id === undefined || event?.data?.run_id === runId)
  )).length;
  const promptFailureCount = events.filter((event) => (
    event.event_type === 'prompt.failed'
    && (event?.data?.run_id === undefined || event?.data?.run_id === runId)
  )).length;

  const methodCounts = {};
  const protocolEventCounts = {};
  const terminalResponses = [];
  for (const entry of entries) {
    if (entry.method) methodCounts[entry.method] = (methodCounts[entry.method] ?? 0) + 1;
    if (entry.protocolEvent) {
      protocolEventCounts[entry.protocolEvent] = (protocolEventCounts[entry.protocolEvent] ?? 0) + 1;
    }
    if (entry.correlatedPromptId && entry.type.endsWith('response')) {
      terminalResponses.push({
        at: entry.at,
        messageId: entry.messageId,
        type: entry.type,
        failureKind: entry.failureKind,
      });
    }
  }

  return {
    scenario: scenario.id,
    runId: safeIdentifier(runId),
    status: lastStatus || 'timeout',
    durationMs: Date.now() - startedAt,
    transitions,
    userMessageCount,
    assistantMessageCount,
    promptDeltaCount,
    promptFailureCount,
    failureKind: runErrorKind || eventFailureKind || proxyFailureKind,
    eventTypes,
    hookSignals: deduplicateMetadata([...eventHookSignals, ...proxyHookSignals]),
    permissions: {
      requests: permissionRequests,
      responses: permissionResponses,
      cancelled: cancelledPermissions,
    },
    acp: {
      messageCount: entries.length,
      methodCounts,
      protocolEventCounts,
      promptRequestIds: entries
        .filter((entry) => entry.method === 'session/prompt' && entry.messageId)
        .map((entry) => entry.messageId),
      terminalResponses,
    },
  };
}

function readDiagnosticDirectory(directory) {
  if (!existsSync(directory)) return { entries: [], files: 0, invalidLines: 0 };
  const files = readdirSync(directory)
    .filter((name) => name.endsWith('.jsonl'))
    .sort();
  const entries = [];
  let invalidLines = 0;
  for (const name of files) {
    const lines = readFileSync(join(directory, name), 'utf8').split(/\r?\n/).filter(Boolean);
    for (const line of lines) {
      try {
        entries.push(JSON.parse(line));
      } catch {
        invalidLines += 1;
      }
    }
  }
  entries.sort((left, right) => String(left.at).localeCompare(String(right.at)));
  return { entries, files: files.length, invalidLines };
}

function assertSafeTemporaryRoot(root) {
  const temporaryRoot = realpathSync(tmpdir());
  const canonical = realpathSync(root);
  const relationship = relative(temporaryRoot, canonical);
  const isDirectChild = dirname(canonical).toLowerCase() === temporaryRoot.toLowerCase()
    && basename(canonical).startsWith(TEMP_PREFIX);
  if (!isDirectChild || relationship === '' || relationship === '..'
    || relationship.startsWith('..' + sep) || isAbsolute(relationship)
    || relationship.includes(sep)) {
    throw new SafeDiagnosticError('unsafe-cleanup-root');
  }
  const details = lstatSync(canonical);
  if (!details.isDirectory() || details.isSymbolicLink()) {
    throw new SafeDiagnosticError('unsafe-cleanup-root');
  }
  return canonical;
}

function cleanTemporaryRoot(root) {
  const canonical = assertSafeTemporaryRoot(root);
  rmSync(canonical, { recursive: true, force: true });
}

async function cleanTemporaryRootWithRetry(root) {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      cleanTemporaryRoot(root);
      return true;
    } catch {
      await delay(250);
    }
  }
  return false;
}

function verdictFor(scenarios) {
  if (scenarios.some((item) => item.failureKind === 'user-prompt-submit-hook-blocked')) {
    return 'reproduced-hook-block';
  }
  if (scenarios.every((item) => item.status === 'completed' && item.promptDeltaCount > 0)) {
    return 'not-reproduced';
  }
  if (scenarios.some((item) => item.status === 'timeout')) return 'inconclusive-timeout';
  if (scenarios.some((item) => item.failureKind === 'authorization-or-permission-denied')) {
    return 'blocked-by-policy';
  }
  return 'inconclusive-runtime-failure';
}

async function runDiagnostic(options) {
  let stage = 'preflight';
  let root = null;
  let diagnostics = null;
  let service = null;
  let scenarios = [];
  let serviceStdoutBytes = 0;
  let serviceStderrBytes = 0;
  try {
    if (!existsSync(options.cuemesh)) throw new SafeDiagnosticError('cuemesh-not-found');
    if (!existsSync(options.workspace)) throw new SafeDiagnosticError('workspace-not-found');

    stage = 'create-isolated-root';
    const workspace = realpathSync(options.workspace);
    root = mkdtempSync(join(tmpdir(), TEMP_PREFIX));
    const manifests = join(root, 'manifests');
    diagnostics = join(root, 'diagnostics');
    const runDirectory = join(root, 'run');
    mkdirSync(manifests, { recursive: true });
    mkdirSync(diagnostics, { recursive: true });
    mkdirSync(runDirectory, { recursive: true });

    stage = 'resolve-codebuddy';
    const codebuddy = resolveCodeBuddyInvocation();
    const proxyInvocation = {
      command: process.execPath,
      args: [
        SCRIPT_PATH,
        '--proxy',
        '--diagnostic-dir',
        diagnostics,
        '--',
        codebuddy.command,
        ...codebuddy.args,
      ],
    };
    stage = 'write-manifest';
    writeManifest(join(manifests, 'codebuddy-diagnostic.cuemesh.yaml'), proxyInvocation);

    const token = randomBytes(32).toString('hex');
    const environment = isolatedEnvironment(root, manifests, workspace, token);
    stage = 'spawn-cuemesh';
    service = spawn(options.cuemesh, ['serve', '--mode', 'local', '--bind', '127.0.0.1:0'], {
      cwd: workspace,
      env: environment,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    service.stdout.on('data', (chunk) => {
      serviceStdoutBytes += chunk.length;
    });
    service.stderr.on('data', (chunk) => {
      serviceStderrBytes += chunk.length;
    });

    stage = 'wait-for-cuemesh';
    const endpoint = await waitForEndpoint(
      join(root, 'run', 'cuemesh.endpoint.json'),
      service,
      options.timeoutMs,
    );
    const base = 'http://' + endpoint.bind + '/api/v1';
    for (const scenario of SCENARIOS) {
      stage = 'run-scenario-' + scenario.id;
      scenarios.push(await runScenario(
        base,
        token,
        scenario,
        options,
        () => readDiagnosticDirectory(diagnostics).entries,
      ));
    }
    stage = 'read-diagnostics';
    const diagnosticFile = readDiagnosticDirectory(diagnostics);
    stage = 'build-result';
    const result = {
      status: 'diagnostic-complete',
      verdict: verdictFor(scenarios),
      isolation: {
        ownedCueMeshProcess: true,
        existingProcessesTouched: false,
        existingWindowsTouched: false,
        existingHookSettingsModified: false,
        workspacePreserved: true,
      },
      scenarios,
      proxy: {
        files: diagnosticFile.files,
        invalidLines: diagnosticFile.invalidLines,
        rawPayloadPersisted: false,
        stderrPersisted: false,
      },
      service: {
        stdoutBytes: serviceStdoutBytes,
        stderrBytes: serviceStderrBytes,
      },
    };
    stage = 'stop-cuemesh';
    await stopOwnedProcessTree(service);
    stage = 'cleanup';
    const cleaned = options.keepArtifacts ? false : await cleanTemporaryRootWithRetry(root);
    if (options.keepArtifacts) {
      result.artifactsRetained = true;
      result.artifactRoot = root;
    } else if (!cleaned) {
      result.artifactsRetained = true;
      result.artifactRoot = root;
    } else {
      result.artifactsRetained = false;
    }
    return result;
  } catch (error) {
    const failureStage = stage;
    if (service) {
      try {
        await stopOwnedProcessTree(service);
      } catch {
        // The original failure is more actionable than cleanup metadata.
      }
    }
    if (root && !options.keepArtifacts) {
      try {
        await cleanTemporaryRootWithRetry(root);
      } catch {
        // Cleanup is best effort after the diagnostic has already failed.
      }
    }
    if (error instanceof SafeDiagnosticError) {
      throw new SafeDiagnosticError(error.code, {
        ...error.details,
        stage: error.details.stage || failureStage,
      });
    }
    throw new SafeDiagnosticError('internal-error', {
      stage: failureStage,
      errorType: safeMethod(error?.name) || 'unknown',
      errorCode: safeMethod(error?.code),
    });
  }
}

async function main() {
  const argv = process.argv.slice(2);
  if (argv.includes('--proxy')) {
    try {
      return await runProxy(parseProxyOptions(argv));
    } catch (error) {
      return error instanceof SafeDiagnosticError && error.code === 'invalid-proxy-arguments' ? 1 : 1;
    }
  }

  let options;
  try {
    options = parseOptions(argv);
  } catch {
    return 1;
  }
  if (options.help) {
    printUsage();
    return 0;
  }

  try {
    const result = await runDiagnostic(options);
    process.stdout.write(JSON.stringify(result, null, 2) + '\n');
    return result.verdict === 'inconclusive-timeout'
      || result.verdict === 'inconclusive-runtime-failure' ? 2 : 0;
  } catch (error) {
    const safe = error instanceof SafeDiagnosticError
      ? { status: 'setup-failed', reason: error.code, ...error.details }
      : { status: 'setup-failed', reason: 'internal-error' };
    process.stdout.write(JSON.stringify(safe, null, 2) + '\n');
    return 1;
  }
}

const invokedDirectly = process.argv[1]
  && pathToFileURL(resolve(process.argv[1])).href === import.meta.url;
if (invokedDirectly) {
  const exitCode = await main();
  process.exitCode = exitCode;
}
