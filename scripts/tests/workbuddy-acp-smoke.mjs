import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { access, lstat, mkdir, mkdtemp, readFile, realpath, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';

const requestedVersion = argument('--version') ?? '5.12.1';
if (!/^\d+\.\d+\.\d+$/.test(requestedVersion)) {
  throw new Error('--version must be a numeric WorkBuddy version such as 5.12.1.');
}
const timeoutMs = Number(process.env.WORKBUDDY_ACP_TIMEOUT_MS ?? 180_000);
if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 10_000) {
  throw new Error('WORKBUDDY_ACP_TIMEOUT_MS must be an integer of at least 10000.');
}

function argument(name) {
  const index = process.argv.indexOf(name);
  return index >= 0 ? process.argv[index + 1] : undefined;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function run(program, args, options = {}) {
  return new Promise((resolveRun, rejectRun) => {
    const child = spawn(program, args, {
      cwd: options.cwd,
      env: options.env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => { stdout = (stdout + chunk).slice(-64 * 1024); });
    child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-64 * 1024); });
    child.once('error', rejectRun);
    const timer = setTimeout(() => {
      child.kill();
      rejectRun(new Error(`${program} probe timed out.`));
    }, options.timeout ?? 15_000);
    child.once('exit', (code, signal) => {
      clearTimeout(timer);
      resolveRun({ code, signal, stdout, stderr });
    });
  });
}

async function discoverWorkBuddy(explicitApp, explicitEntry) {
  if (explicitApp || explicitEntry) {
    if (!explicitApp || !explicitEntry) {
      throw new Error('Pass both --app and --entry, or neither for safe auto-discovery.');
    }
    return { app: resolve(explicitApp), entry: resolve(explicitEntry) };
  }

  const localAppData = process.env.LOCALAPPDATA;
  if (!localAppData) throw new Error('LOCALAPPDATA is unavailable; pass --app and --entry.');
  const versionsRoot = join(localAppData, 'Programs', 'WorkBuddy', 'versions');
  const versionRoot = join(versionsRoot, requestedVersion);
  const app = join(versionRoot, 'WorkBuddy-app.exe');
  const entry = join(versionRoot, 'resources', 'app.asar.unpacked', 'cli', 'bin', 'codebuddy');
  await access(app);
  await access(entry);
  return { app, entry };
}

async function inspectProgram(app, entry) {
  const appStat = await stat(app);
  const entryStat = await stat(entry);
  assert.ok(appStat.isFile(), 'WorkBuddy-app.exe is missing.');
  assert.ok(entryStat.isFile(), 'The bundled codebuddy entry is missing.');
  assert.ok(entryStat.size > 1_000, 'The bundled codebuddy entry is unexpectedly small.');

  const scriptRoot = resolve(dirname(entry), '..', '..', '..', '..');
  assert.equal(scriptRoot, resolve(dirname(app)), 'The ACP entry is not inside the selected WorkBuddy version.');

  // PowerShell 7 carries Microsoft.PowerShell.Security in this environment;
  // the legacy powershell.exe host can fail to autoload that module.
  const powershell = process.env.POWERSHELL_EXE || 'pwsh.exe';
  const inspectionCommand = '$sig = Get-AuthenticodeSignature -LiteralPath $env:WORKBUDDY_APP; ' +
    '$v = (Get-Item -LiteralPath $env:WORKBUDDY_APP).VersionInfo; ' +
    '$status = $sig.Status.ToString(); $signer = $sig.SignerCertificate.Subject; ' +
    '$file = $v.FileVersion; $product = $v.ProductVersion; ' +
    'ConvertTo-Json -Compress -InputObject ([pscustomobject]@{' +
    'status=$status;signer=$signer;fileVersion=$file;productVersion=$product})';
  const inspection = await run(powershell, [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-EncodedCommand',
    Buffer.from(inspectionCommand, 'utf16le').toString('base64'),
  ], {
    cwd: dirname(app),
    timeout: 15_000,
    env: { ...process.env, WORKBUDDY_APP: app },
  });
  assert.equal(inspection.code, 0, 'PowerShell could not inspect the WorkBuddy executable.');
  const signature = JSON.parse(inspection.stdout.trim());
  assert.equal(signature.status, 'Valid', 'WorkBuddy-app.exe does not have a valid Authenticode signature.');
  assert.match(signature.signer, /Tencent Technology \(Shenzhen\) Company Limited/i,
    'WorkBuddy-app.exe is not signed by Tencent Technology (Shenzhen) Company Limited.');
  assert.equal(signature.fileVersion, requestedVersion, 'WorkBuddy-app.exe has an unexpected version.');

  return {
    appVersion: signature.fileVersion,
    productVersion: signature.productVersion,
    signer: signature.signer,
    appSha256: sha256(await readFile(app)),
    entrySha256: sha256(await readFile(entry)),
    entrySize: entryStat.size,
  };
}

function runtimeEnvironment(workspace) {
  const inherited = { ...process.env };
  delete inherited.CODEBUDDY_FORCE_LITE_WB_BUNDLE;
  delete inherited.CODEBUDDY_FORCE_HEADLESS_BUNDLE;
  return {
    ...inherited,
    ELECTRON_RUN_AS_NODE: '1',
    CODEBUDDY_DISABLE_COMPILE_CACHE: '1',
    CUEMESH_WORKSPACE: workspace,
  };
}

async function probeCli(app, entry, workspace) {
  const result = await run(app, [entry, '--version'], {
    cwd: workspace,
    env: runtimeEnvironment(workspace),
    timeout: 30_000,
  });
  assert.equal(result.code, 0, 'The bundled codebuddy CLI did not complete --version.');
  const version = result.stdout.trim().split(/\r?\n/, 1)[0];
  assert.match(version, /^\d+\.\d+\.\d+(?:[-+][0-9A-Za-z.-]+)?$/, 'The bundled codebuddy CLI returned an invalid version.');
  return version;
}

async function inspectBundles(entry) {
  const dist = resolve(dirname(entry), '..', 'dist');
  const present = async (name) => access(join(dist, name)).then(() => true, () => false);
  return {
    headless: await present('codebuddy-headless.js'),
    full: await present('codebuddy.js'),
    liteWb: await present('codebuddy-lite-wb.mjs'),
  };
}

function redactDiagnostic(value) {
  return value
    .replace(/([?&]password=)[^&\s]+/ig, '$1[REDACTED]')
    .replace(/(password\s*[:=]\s*)\S+/ig, '$1[REDACTED]')
    .replace(/((?:access_?token|refresh_?token|authorization|cookie)\s*["']?\s*[:=]\s*["']?)[^\s,}"']+/ig, '$1[REDACTED]')
    .replace(/[A-Za-z0-9_-]{80,}/g, '[REDACTED]')
    .slice(0, 512);
}

class AcpClient {
  #child;
  #nextId = 1;
  #pending = new Map();
  #updates = [];
  #stderrBytes = 0;
  #stderrTail = '';
  #stdoutDiagnostics = [];
  #closed;
  #exit;

  constructor(child) {
    this.#child = child;
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on('line', (line) => this.#receive(line));
    child.stderr.on('data', (chunk) => {
      this.#stderrBytes += chunk.length;
      this.#stderrTail = (this.#stderrTail + chunk.toString('utf8')).slice(-8 * 1024);
    });
    child.once('error', (error) => this.#rejectAll(error));
    this.#exit = new Promise((resolveExit) => child.once('exit', (code, signal) => {
      this.#closed = { code, signal };
      this.#rejectAll(new Error(`WorkBuddy ACP exited (code=${code}, signal=${signal ?? 'none'}).`));
      resolveExit();
    }));
  }

  #receive(line) {
    if (!line.trim()) return;
    let message;
    try {
      message = JSON.parse(line);
    } catch {
      if (this.#stdoutDiagnostics.length < 8) {
        this.#stdoutDiagnostics.push(redactDiagnostic(line.trim()));
      }
      return;
    }
    if (message.method === 'session/update') {
      this.#updates.push(message.params ?? {});
      return;
    }
    if (message.method && message.id !== undefined) {
      const result = message.method === 'session/request_permission'
        ? { outcome: { outcome: 'cancelled' } }
        : undefined;
      const response = result
        ? { jsonrpc: '2.0', id: message.id, result }
        : { jsonrpc: '2.0', id: message.id, error: { code: -32601, message: 'Client method is not enabled.' } };
      this.#child.stdin.write(`${JSON.stringify(response)}\n`);
      return;
    }
    if (message.id !== undefined && this.#pending.has(message.id)) {
      const pending = this.#pending.get(message.id);
      this.#pending.delete(message.id);
      clearTimeout(pending.timer);
      pending.resolve(message);
    }
  }

  #rejectAll(error) {
    for (const pending of this.#pending.values()) {
      clearTimeout(pending.timer);
      pending.reject(error);
    }
    this.#pending.clear();
  }

  request(method, params) {
    const id = this.#nextId++;
    const response = new Promise((resolveResponse, rejectResponse) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id);
        rejectResponse(new Error(`ACP ${method} timed out.`));
      }, timeoutMs);
      this.#pending.set(id, { resolve: resolveResponse, reject: rejectResponse, timer });
    });
    this.#child.stdin.write(`${JSON.stringify({ jsonrpc: '2.0', id, method, params })}\n`);
    return response;
  }

  takeUpdates() {
    return this.#updates.splice(0);
  }

  stderrState() {
    return {
      bytes: this.#stderrBytes,
      tailLength: this.#stderrTail.length,
      diagnostics: redactDiagnostic(this.#stderrTail),
      nonJsonStdoutLines: this.#stdoutDiagnostics,
    };
  }

  async close() {
    if (this.#closed) return this.#closed;
    this.#child.stdin.end();
    await Promise.race([this.#exit, delay(5_000)]);
    if (!this.#closed) this.#child.kill();
    await Promise.race([this.#exit, delay(5_000)]);
    return this.#closed ?? { code: null, signal: 'STILL_RUNNING' };
  }
}

async function canonicalIsolatedRoot(root) {
  const [expectedTemp, isolated] = await Promise.all([
    realpath(tmpdir()),
    realpath(root),
  ]);
  const relationship = relative(expectedTemp, isolated);
  const inTemp = relationship !== '' && relationship !== '..'
    && !relationship.startsWith(`..${sep}`) && !isAbsolute(relationship)
    && !relationship.includes(sep);
  const sameParent = dirname(isolated).toLowerCase() === expectedTemp.toLowerCase();
  const expectedName = basename(isolated).startsWith('dcc-desktop-workbuddy-acp-');
  assert.ok(inTemp && sameParent && expectedName,
    'Refusing to remove an unrecognized temporary workspace.');
  const details = await lstat(isolated);
  assert.ok(details.isDirectory() && !details.isSymbolicLink(),
    'Refusing to recursively remove a non-directory or reparse-point temporary root.');
  return isolated;
}

function rpcResult(response, method) {
  if (response.error) throw new Error(`${method} failed: ${response.error.message ?? 'unknown ACP error'}`);
  assert.equal(response.jsonrpc, '2.0');
  assert.ok(response.result && typeof response.result === 'object', `${method} returned no result object.`);
  return response.result;
}

function textFromUpdate(update) {
  const chunks = [];
  const visit = (value) => {
    if (!value || typeof value !== 'object') return;
    if (typeof value.text === 'string') chunks.push(value.text);
    if (Array.isArray(value.content)) value.content.forEach(visit);
    else if (value.content && typeof value.content === 'object') visit(value.content);
  };
  visit(update.update);
  return chunks.join('');
}

function updateSummary(updates) {
  return updates.map((params) => ({
    sessionId: params.sessionId,
    kind: params.update?.sessionUpdate ?? 'unknown',
    text: textFromUpdate(params),
  }));
}

function modelOptions(session) {
  const source = session.models;
  const available = Array.isArray(source) ? source : source?.availableModels ?? source?.available;
  if (!Array.isArray(available)) {
    return { available: false, shape: source && typeof source === 'object' ? Object.keys(source) : [] };
  }
  return {
    available: true,
    current: source?.currentModelId ?? source?.current ?? session.currentModelId ?? null,
    options: available.map((item) => ({
      id: item?.modelId ?? item?.id ?? item?.value ?? null,
      name: item?.name ?? item?.label ?? null,
    })),
  };
}

async function prompt(client, sessionId, text, expectedMarker) {
  client.takeUpdates();
  const result = rpcResult(await client.request('session/prompt', {
    sessionId,
    prompt: [{ type: 'text', text }],
  }), 'session/prompt');
  const updates = updateSummary(client.takeUpdates());
  assert.ok(typeof result.stopReason === 'string' && result.stopReason.length > 0,
    'session/prompt returned no completion reason.');
  assert.ok(updates.length > 0, 'session/prompt emitted no session/update notifications.');
  assert.ok(updates.every((item) => item.sessionId === sessionId),
    'A session/update notification referenced a different session.');
  const agentChunks = updates.filter((item) => item.kind === 'agent_message_chunk' || item.kind === 'agent_message');
  assert.ok(agentChunks.length > 0, 'session/prompt emitted no agent message update.');
  const responseText = agentChunks.map((item) => item.text).join('');
  assert.ok(responseText.trim().length > 0, 'The agent message update contained no text.');
  if (expectedMarker) assert.ok(responseText.includes(expectedMarker), 'The follow-up reply did not retain the prior-turn marker.');
  return {
    stopReason: result.stopReason,
    updateKinds: updates.map((item) => item.kind),
    agentChunkCount: agentChunks.length,
    responseLength: responseText.length,
    markerVerified: expectedMarker ? true : undefined,
    response: responseText,
  };
}

const discovered = await discoverWorkBuddy(argument('--app'), argument('--entry'));
console.log('WorkBuddy ACP smoke: verifying signed installation');
const program = await inspectProgram(discovered.app, discovered.entry);
const bundles = await inspectBundles(discovered.entry);
const root = await mkdtemp(join(tmpdir(), 'dcc-desktop-workbuddy-acp-'));
try {
  const isolatedRoot = await canonicalIsolatedRoot(root);
  const workspace = join(isolatedRoot, 'workspace');
  await mkdir(workspace);
  console.log('WorkBuddy ACP smoke: probing bundled CLI');
  const cliVersion = await probeCli(discovered.app, discovered.entry, workspace);

  const child = spawn(discovered.app, [discovered.entry, '--acp'], {
    cwd: workspace,
    env: runtimeEnvironment(workspace),
    windowsHide: true,
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const client = new AcpClient(child);
  let report;
  try {
    console.log('WorkBuddy ACP smoke: initialize');
    const initialize = rpcResult(await client.request('initialize', {
      protocolVersion: 1,
      clientInfo: { name: 'dcc-mcp-desktop-workbuddy-acp-smoke', version: '0.1.0' },
      clientCapabilities: {},
    }), 'initialize');
    assert.equal(initialize.protocolVersion, 1, 'The runtime negotiated an unexpected ACP protocol version.');

    console.log('WorkBuddy ACP smoke: session/new');
    const session = rpcResult(await client.request('session/new', { cwd: workspace, mcpServers: [] }), 'session/new');
    assert.equal(typeof session.sessionId, 'string');
    assert.ok(session.sessionId.length > 0, 'session/new returned no sessionId.');
    const models = modelOptions(session);

    console.log('WorkBuddy ACP smoke: first prompt');
    const first = await prompt(client, session.sessionId,
      'Remember the exact marker ACP-7F3A. Reply with STORED only. Do not use tools or modify files.');
    console.log('WorkBuddy ACP smoke: follow-up prompt');
    const second = await prompt(client, session.sessionId,
      'Return only the exact marker from the previous turn. Do not use tools or modify files.', 'ACP-7F3A');

    report = {
      status: 'PASS',
      environment: {
        platform: process.platform,
        arch: process.arch,
        node: process.version,
        workbuddyVersion: program.appVersion,
        workbuddyProductVersion: program.productVersion,
        cliVersion,
        forcedLiteWb: false,
        forcedHeadless: false,
        bundles,
        protocolVersion: initialize.protocolVersion,
        authenticatedVia: 'inherited-login-state',
        isolatedWorkspace: true,
      },
      integrity: {
        authenticode: 'Valid',
        signer: program.signer,
        appSha256: program.appSha256,
        bundledEntrySha256: program.entrySha256,
        bundledEntryAuthenticode: 'not-signed-individually',
      },
      initialize: {
        agentCapabilities: initialize.agentCapabilities ?? {},
        authMethodCount: Array.isArray(initialize.authMethods) ? initialize.authMethods.length : 0,
      },
      session: {
        sessionIdReturned: true,
        modelOptions: models,
      },
      first,
      followUp: second,
      stderr: client.stderrState(),
    };
  } catch (error) {
    report = {
      status: 'FAIL',
      stage: redactDiagnostic(error.message),
      environment: {
        platform: process.platform,
        arch: process.arch,
        workbuddyVersion: program.appVersion,
        workbuddyProductVersion: program.productVersion,
        cliVersion,
        forcedLiteWb: false,
        forcedHeadless: false,
        bundles,
      },
      integrity: {
        authenticode: 'Valid',
        signer: program.signer,
        appSha256: program.appSha256,
        bundledEntrySha256: program.entrySha256,
      },
      stderr: client.stderrState(),
    };
  } finally {
    const exit = await client.close();
    if (report) report.processExit = exit;
  }

  (report.status === 'PASS' ? console.log : console.error)(JSON.stringify(report, null, 2));
  if (report.status !== 'PASS') process.exitCode = 1;
} finally {
  const isolated = await canonicalIsolatedRoot(root);
  await rm(isolated, { recursive: true, force: true, maxRetries: 3, retryDelay: 100 });
}
