// No render tree or test doubles. The launcher owns an ephemeral service, not a user's chat.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { agentSession, checkScheduler, replyForRun, SessionOperationError } from '../../src/api/agentSession';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { cuemeshClient as client } from '../../src/api/cuemeshClient';
import { useWorkbenchStore as store } from '../../src/stores/useWorkbenchStore';
import { sendForegroundPrompt } from '../../src/stores/foregroundPolicy';
import { engineOwner } from '../../src/stores/engineSelection';
import { conversationTarget, openRuntimeConversation, runtimePeer } from '../../src/windows/main/composer/runtimeConversation';
import { readRuntimeDirectory } from '../../src/windows/main/composer/runtimeDiscovery';
import { effortScale } from '../../src/lib/effortScale';
import { readClientHealth } from '../../src/lib/clientHealth';
import { WORKBENCH_PREFS } from '../../src/lib/companionPreferences';
import { useSessionPolicyStore as permissions } from '../../src/stores/sessionPolicy';
import { nativePolicyIssue } from '../../src/api/sessionPolicy';

type Actor = 'workbuddy' | 'codex' | 'codebuddy';
const read = store.getState;
const results: Record<string, unknown>[] = [];
let stage = 'start';
function report(row: Record<string, unknown>) {
  results.push(row);
  console.error(JSON.stringify({ progress: row }));
}
function check(value: unknown, code: string): asserts value {
  if (!value) throw new ContractError(code);
}
class ContractError extends Error {}

function active() {
  const state = read();
  return state.threads.find(thread => thread.id === state.activeThreadId);
}
function owner() {
  return engineOwner(active(), read().activeAgentId, client.getConnectionRevision());
}
async function change(to: Actor, copyText: boolean, resume?: string) {
  stage = 'switch-' + to;
  const before = owner();
  const target = conversationTarget(to, before.agentId, {
    agents: read().cuemeshAgents, runtimes: read().cuemeshRuntimes,
  }, false);
  check(target?.agentId === to, 'not-admitted');
  const peer = runtimePeer(before, target);
  check(peer?.sessionId === resume, 'unexpected-peer');
  const ok = await openRuntimeConversation(target, client, read,
    () => before.connection === client.getConnectionRevision(), { resume: peer, copyText, newChat: !resume });
  check(ok && owner().agentId === to && owner().sessionId, 'unconfirmed-switch');
  if (resume) check(resume === owner().sessionId, 'wrong-conversation');
  for (let i = 0; i < 240 && !read().modelCatalog.sessionManaged; i++) await wait(100);
  return owner().sessionId!;
}

async function select(actor: Actor) {
  stage = 'models-' + actor;
  const session = owner().sessionId!;
  const catalog = read().modelCatalog;
  check(catalog.sessionManaged && !catalog.unconfirmed && catalog.models.length, 'missing-model-catalog');
  const matches = catalog.models.filter(item => !item.disabled &&
    /(?:^|\/)(?:hunyuan|hy)[-.\d]*-?flash$/i.test(item.value));
  check(matches.length === 1, 'missing-or-ambiguous-flash-model');
  const model = matches[0].value;
  if (actor === 'codebuddy' && model === catalog.currentModel) {
    const other = catalog.models.find(row => !row.disabled && row.value !== model);
    check(other, 'no-alternative-model');
    await read().selectModelOption(other.value);
    check(read().modelCatalog.currentModel === other.value, 'initial-choice-unconfirmed');
  }
  const changing = read().modelCatalog.currentModel !== model;
  const start = performance.now();
  if (changing) await read().selectModelOption(model);
  const selected = performance.now();
  const next = read().modelCatalog;
  check(!next.unconfirmed && next.currentModel === model, 'model-not-confirmed');
  const { levels } = effortScale(next.efforts);
  const choice = levels.find(row => row.value !== next.currentEffort);
  if (choice && !next.effortReadOnly) await read().selectEffortOption(choice.value);
  const readStart = performance.now();
  const confirmed = await client.discoverModelCatalog(actor, session);
  check(!confirmed.unconfirmed && confirmed.currentModel === model &&
    confirmed.currentEffort === read().modelCatalog.currentEffort &&
    (!choice || next.effortReadOnly || confirmed.currentEffort === choice.value), 'provider-mismatch');
  report({ stage, models: confirmed.models.length, levels: levels.length, confirmed: true,
    changed: changing, selectionMs: Math.round(selected - start), readbackMs: Math.round(performance.now() - readStart) });
  return { session, actor, model, effort: confirmed.currentEffort };
}

async function checkPolicy(actor: Actor) {
  stage = 'policy-' + actor;
  const scope = { agentId: actor, sessionId: owner().sessionId!, connectionRevision: client.getConnectionRevision() };
  const state = await permissions.getState().load(scope);
  check(state.policy, 'policy-' + (state.error ?? state.status));
  if (state.policy.sync_state === 'unsupported') {
    check(actor !== 'codex' && !state.canSave && !state.choices.length, 'unavailable-policy');
    const api = agentSession(client, scope);
    const result = await api.inspect();
    const selector = result.nativeMode;
    check(result.activity === 'idle', 'busy-session');
    check(selector?.canRestrict && selector.restriction, 'no-bounded-native-mode');
    const saved = await api.restrict(state.policy.revision, selector.current);
    const fresh = await api.inspect();
    check(saved.nativeMode?.current === selector.restriction &&
      fresh.nativeMode?.current === selector.restriction && !fresh.policy.verified, 'mode-not-confirmed');
    report({ stage, state: 'unsupported', native: fresh.nativeMode.current,
      changed: selector.current !== selector.restriction, confirmed: true, sandboxVerified: fresh.policy.verified });
    return;
  }
  check(state.canSave && state.choices.includes('plan'), 'plan-unavailable');
  const saved = await permissions.getState().save(scope, 'plan', state.policy.revision);
  check(saved.policy?.sync_state === 'configured', 'not-configured');
  const proof = await client.getSessionPolicy(scope);
  const bounded = actor === 'codex'
    ? proof.provider === 'codex-app-server' && proof.configured?.sandbox === 'read-only' &&
      proof.configured.approval_policy === 'on-request'
    : proof.provider === 'workbuddy-code' && proof.configured?.permission_mode === 'plan' &&
      !proof.configured.sandbox && !proof.configured.approval_policy;
  check(proof.revision === state.policy.revision + 1 && proof.desired?.permission_mode === 'plan' &&
    bounded && !nativePolicyIssue(proof) && !proof.proven_callable && !proof.effective, 'invalid-policy-readback');
  report({ stage, state: proof.sync_state, configured: proof.configured?.sandbox ?? proof.configured?.permission_mode });
}

type Selected = Awaited<ReturnType<typeof select>>;

function sessionFor(side: Selected) {
  return agentSession(client, {
    agentId: side.actor, sessionId: side.session, connectionRevision: client.getConnectionRevision(),
  });
}

async function preflight(side: Selected) {
  stage = 'inspect-' + side.actor;
  const snapshot = await sessionFor(side).inspect();
  check(snapshot.model === side.model && snapshot.effort === (side.effort || null), 'catalog-drift');
  check(!snapshot.approvals.length && snapshot.activity === 'idle', 'unexpected-activity');
  if (side.actor === 'codex') {
    check(snapshot.policy.configured === 'read-only' && !snapshot.policy.effective, 'expected-read-only');
  } else if (snapshot.policy.provider === 'workbuddy-code') {
    check(snapshot.policy.state === 'configured' && snapshot.policy.configured === 'plan' &&
      !snapshot.policy.verified && !snapshot.policy.effective && !snapshot.nativeMode, 'expected-native-plan');
  } else {
    check(snapshot.policy.state === 'unsupported' && !snapshot.policy.canRestrict &&
      snapshot.nativeMode && ['plan', 'read-only'].includes(snapshot.nativeMode.current), 'mode-not-restored');
  }
  const access = snapshot.policy.fullAccess;
  const reason = snapshot.policy.state === 'unsupported' ? 'provider' : 'localConnection';
  check(access.agentCanGrant === false && access.state === 'unavailable' && access.reason === reason,
    'unexpected-review-authority');
  report({ stage, permission: snapshot.policy.state, nativeMode: snapshot.nativeMode?.current ?? null,
    fullAccess: access.reason, agentCanGrant: access.agentCanGrant, modelConfirmed: true });
  return { revision: snapshot.policy.revision, expectedMode: snapshot.nativeMode?.current };
}

async function echoOnce(side: Selected, prompt: string, marker: string, proof: Awaited<ReturnType<typeof preflight>>) {
  stage = 'echo-' + side.actor;
  const api = sessionFor(side);
  const requestId = randomUUID();
  const entry = { stage, submitted: false, receipt: '', status: '', markerMatched: false,
    storedUser: 0, storedReply: 0, policy: '', effective: '', verified: false, nativeReplyMatched: false,
    replyBound: false, modelRetained: false, failure: null as string | null };
  report(entry);
  const accepted = side.actor === 'codebuddy'
    ? await throughComposer(side, prompt)
    : await api.submit(prompt, requestId, side.model, proof.revision, proof.expectedMode, side.effort || null);
  entry.submitted = true;
  entry.receipt = accepted.status;
  console.error(JSON.stringify({ stage, receipt: accepted.status }));
  const deadline = Date.now() + 70_000;
  while (Date.now() < deadline) {
    const outcome = await api.observe(accepted.runId);
    if (entry.status !== outcome.status) console.error(JSON.stringify({ stage, status: outcome.status }));
    entry.status = outcome.status;
    entry.failure = outcome.failure;
    entry.policy = outcome.policy.state;
    entry.effective = outcome.policy.effective ?? '';
    entry.verified = outcome.policy.verified;
    if (outcome.awaitingApproval) throw new ContractError('approval-required');
    if (outcome.terminal) {
      const { messages } = await client.getSessionMessages(side.session);
      entry.nativeReplyMatched = outcome.reply?.trim() === marker;
      const current = await client.discoverModelCatalog(side.actor, side.session);
      entry.modelRetained = !current.unconfirmed && current.currentModel === side.model;
      const users = messages.filter(m => m.role === 'user');
      const replies = messages.filter(m => m.role === 'assistant');
      entry.storedUser = users.length;
      entry.storedReply = replies.length;
      entry.replyBound = outcome.confirmedInHistory && replies.length === 1 &&
        replyForRun(replies[0], side.session, accepted.runId);
      entry.markerMatched = replies.length === 1 && replies[0].content.trim() === marker;
      check(outcome.status === 'completed', 'runtime-failed');
      check(users.length === 1 && users[0].content === prompt, 'message-count');
      check(entry.replyBound, 'unbound-reply');
      check(entry.markerMatched && entry.nativeReplyMatched, 'marker-mismatch');
      check(entry.modelRetained, 'model-drift');
      if (side.actor === 'codex') check(entry.verified && entry.effective === 'read-only', 'policy-unverified');
      if (outcome.policy.provider === 'workbuddy-code') check(entry.verified && entry.effective === 'plan', 'plan-unverified');
      if (side.actor === 'codebuddy') {
        const turn = active()?.turns.find(row => row.runId === accepted.runId);
        check(!turn?.errorText && turn?.replyMarkdown?.trim() === marker, 'workbench-reply-mismatch');
      }
      return;
    }
    await wait(1000);
  }
  throw new ContractError('receipt-timeout');
}

function inspectFromAgent(input: { origin: string; instance: string; token: string }, side: Selected,
  proof: Awaited<ReturnType<typeof preflight>>) {
  stage = 'agent-cli-' + side.actor;
  const binding = { sessionId: side.session, agentId: side.actor };
  const expected = { ...binding, operation: 'preflight', expectedModel: side.model, expectedEffort: side.effort || null,
    expectedRevision: proof.revision, expectedMode: proof.expectedMode };
  const requests = [
    { ...binding, origin: input.origin, token: input.token, instanceId: input.instance, operation: 'inspect' },
    { ...expected, expectedModel: 'unselected-' + randomUUID() },
    expected,
  ];
  const run = spawnSync(process.execPath, ['node_modules/vite-node/vite-node.mjs', 'scripts/agent-session.ts', '--stream'], {
    windowsHide: true, encoding: 'utf8', timeout: 45_000,
    input: requests.map(request => JSON.stringify(request)).join('\n') + '\n',
  });
  if (run.error || run.signal) {
    const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
    throw new ContractError('inspect-' + (code ?? run.signal));
  }
  const replies = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  check(replies.length === requests.length, 'preflight-receipt-count');
  const [result, conflict, checked] = replies;
  check(run.status === 0 && result.ok, 'inspect-' + (result.code ?? ('exit-' + run.status)));
  check(result.result.sessionId === side.session && result.result.agentId === side.actor &&
    result.result.model === side.model && result.result.scheduler === 'advancing' &&
    result.result.effort === (side.effort || null), 'inspect-mismatch');
  const saved = result.result.policy;
  const bounded = side.actor === 'codex' ? saved?.provider === 'codex-app-server' && saved.configured === 'read-only'
    : saved?.provider === 'workbuddy-code' ? saved.configured === 'plan' && !result.result.nativeMode
    : saved?.provider === 'generic-acp' && saved.state === 'unsupported' &&
      ['plan', 'read-only'].includes(result.result.nativeMode?.current);
  check(result.result.activity === 'idle' && bounded, 'permission-mismatch');
  check(saved.fullAccess?.agentCanGrant === false && saved.fullAccess?.state === 'unavailable' &&
    saved.fullAccess.reason === (saved.state === 'unsupported' ? 'provider' : 'localConnection'), 'agent-review-mismatch');
  check(!conflict.ok && conflict.code === 'selection_changed', 'preflight-accepted-stale-model');
  check(checked.ok && checked.result.submitted === false && checked.result.model === side.model &&
    checked.result.effort === expected.expectedEffort && checked.result.policy.revision === proof.revision &&
    checked.result.sessionId === side.session && checked.result.agentId === side.actor &&
    checked.result.scheduler === 'advancing' && checked.result.nativeMode === (proof.expectedMode ?? null),
    'preflight-' + (checked.code || 'mismatch'));
  report({ stage, confirmed: true, models: result.result.models.length,
    nativeMode: result.result.nativeMode?.current ?? null, staleRejected: true, preflight: true, submitted: 0 });
}

function exerciseControl(input: { origin: string; instance: string; token: string; nonce: string },
  sides: Selected[], choice?: { value: string; expectedModel: string; expectedEffort: string | null; expectedRevision: number }) {
  stage = 'agent-stream';
  check(!input.nonce, 'stream-requires-no-generation');
  const requests: Record<string, unknown>[] = [
    { operation: 'targets', origin: input.origin, token: input.token, instanceId: input.instance },
    ...sides.map(side => ({ operation: 'switch', sessionId: side.session, agentId: side.actor })),
  ];
  const last = sides.at(-1)!;
  const binding = { sessionId: last.session, agentId: last.actor };
  if (choice) requests.push({ operation: 'select', kind: 'model', ...binding, ...choice });
  requests.push({ operation: 'inspect', ...binding });
  const run = spawnSync(process.execPath, ['node_modules/vite-node/vite-node.mjs', 'scripts/agent-session.ts', '--stream'], {
    windowsHide: true, encoding: 'utf8', timeout: 45_000,
    input: requests.map(row => JSON.stringify(row)).join('\n') + '\n',
  });
  check(run.status === 0 && !run.error && !run.signal, 'control-process-failed');
  const replies = run.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  check(replies.length === requests.length, 'receipt-count');
  for (const [i, receipt] of replies.entries()) {
    check(receipt.ok, 'control-' + requests[i].operation + '-' + receipt.code);
  }
  for (const [i, side] of sides.entries()) {
    const directory = replies[0].result.agents as { agentId: string; available: boolean; sessionIds: string[] }[];
    check(directory.some(row => row.agentId === side.actor && row.available && row.sessionIds.includes(side.session)),
      'directory-missing-session');
    const result = replies[i + 1].result;
    check(result.agentId === side.actor && result.sessionId === side.session, 'control-ownership');
  }
  if (choice) check(replies.at(-2).result.changed && replies.at(-2).result.model === choice.value, 'control-no-change');
  const confirmed = replies.at(-1).result;
  check(confirmed.model === last.model && confirmed.activity === 'idle', 'control-readback');
  report({ stage, switches: sides.length, changed: !!choice, confirmed: true, submitted: 0 });
}

let runRequests = 0;
async function throughComposer(side: Selected, text: string) {
  const start = performance.now();
  const cursor = readClientHealth().cursor;
  const s = read();
  check(owner().sessionId === side.session && s.activeAgentId === side.actor &&
    s.modelCatalog.currentModel === side.model && !s.modelCatalog.unconfirmed &&
    !s.pendingModelWrite && !s.runtimeChangePending && !s.pendingImages.length && !s.pendingFiles.length &&
    !s.pendingDccRefs.length && !s.pendingThreadRefs.length && !s.pendingFeedRefs.length && !s.pendingSkillIds.length &&
    !s.composerVoiceMeta && !s.quotedSelection && s.permissionMode === 'approval' && !s.persistentMode, 'unsafe-input');
  s.setComposerText(text);
  if (text === 'DCC_PREFLIGHT') {
    // Press Send twice during an actual native model change. The isolated
    // boundary rejects even the first attempt before the run handler.
    const other = s.modelCatalog.models.find(row => !row.disabled && row.value !== side.model);
    check(other, 'alternative-unavailable');
    await read().selectModelOption(other.value);
    check(read().modelCatalog.currentModel === other.value, 'other-unconfirmed');
    const changing = read().selectModelOption(side.model);
    check(read().pendingModelWrite === side.actor, 'not-in-flight');
    await Promise.all([changing, sendForegroundPrompt(), sendForegroundPrompt()]);
    check(!read().pendingModelWrite && read().modelCatalog.currentModel === side.model, 'lost-confirmation');
  } else {
    await sendForegroundPrompt();
  }
  const turn = active()?.turns.at(-1);
  const proofFile = join(process.env.CUEMESH_HOME!, 'preflight');
  const stopped = existsSync(proofFile) && readFileSync(proofFile, 'utf8') === 'blocked-before-enqueue';
  report({ stage, runRequests, elapsedMs: Math.round(performance.now() - start), admitted: !!turn?.runId,
    stoppedBeforeEnqueue: stopped, failed: !!turn?.errorText });
  if (text === 'DCC_PREFLIGHT') {
    check(stopped && !turn?.runId && !(await client.listRuns()).length && runRequests === 1, 'preflight-not-confirmed');
    check(read().composerText === text, 'draft-not-restored');
    const incidents = readClientHealth(cursor).incidents;
    check(incidents.some(issue => issue.kind === 'delivery' && issue.status === 403), 'undetected-denial');
    check(!JSON.stringify(incidents).includes(text), 'unsafe-diagnostics');
    report({ stage: 'denial-readback', status: 403, draftRecovered: true, detected: true });
    return { runId: '', status: 'blocked_before_enqueue' };
  }
  check(turn?.runId && !stopped, 'workbench-not-admitted');
  return { runId: turn.runId, status: 'admitted' };
}

async function codeBuddy(input: { origin: string; token: string; instance: string; nonce: string }) {
  stage = 'bootstrap-codebuddy';
  const initial = await client.createSession('codebuddy');
  const start = performance.now();
  await read().bootstrapEcosystem();
  const loaded = performance.now();
  await read().selectThread(initial.id);
  check(read().cuemeshOnline && owner().sessionId === initial.id && owner().agentId === 'codebuddy', 'wrong-owner');
  report({ stage, bootstrapMs: Math.round(loaded - start), openMs: Math.round(performance.now() - loaded) });
  await checkPolicy('codebuddy');
  const side = await select('codebuddy');
  const proof = await preflight(side);
  check((await client.getSessionMessages(initial.id)).messages.length === 0, 'unexpected-history');
  inspectFromAgent(input, side, proof);
  await checkScheduler(client, input.instance);
  if (!input.nonce) {
    stage = 'preflight-codebuddy';
    await throughComposer(side, 'DCC_PREFLIGHT');
    const next = read().modelCatalog.models.find(option => !option.disabled && option.value !== side.model);
    check(next, 'control-alternative');
    await read().selectModelOption(next.value);
    const target = await sessionFor(side).inspect();
    check(target.model === next.value && target.nativeMode?.current === proof.expectedMode &&
      target.policy.revision === proof.revision &&
      (proof.expectedMode !== undefined || target.policy.configured === 'plan'), 'control-selection');
    exerciseControl(input, [side], { expectedModel: target.model, expectedEffort: target.effort,
      expectedRevision: target.policy.revision, value: side.model });
    await read().reloadActiveModels();
    check(read().modelCatalog.currentModel === side.model, 'workbench-stale');
    check((await client.getSessionMessages(initial.id)).messages.length === 0, 'unexpected-submit');
    return;
  }
  check(/^[a-f0-9]{24}$/.test(input.nonce), 'invalid-echo');
  const marker = 'DCC_' + input.nonce + '_codebuddy';
  await echoOnce(side, 'Reply with exactly ' + marker + '. Plain text only. Do not use tools.', marker, proof);
}

/** Use a private preferences file and the application's real navigation and attachment actions. */
async function exerciseDraftRoutes() {
  const existing = await client.createSession('codex');
  check(existing.id && existing.agent_id === 'codex', 'missing-destination');
  let selected: Selected | undefined;
  for (const route of ['picker', 'sidebar', 'sync', 'new-chat'] as const) {
    stage = 'draft-' + route;
    const preferences = { leadAgentId: 'codex', activeAgentId: 'workbuddy' };
    localStorage.setItem(WORKBENCH_PREFS, JSON.stringify(preferences));
    await read().bootstrapEcosystem();
    check(read().activeThreadId === null && read().activeAgentId === 'workbuddy' && read().cuemeshOnline,
      'expected-unassigned-composer');
    const note = 'Unsent ' + route;
    read().setComposerText(note);
    await read().attachNativeFileList([new File(['Local note'], 'note.txt', { type: 'text/plain' })]);
    const file = read().pendingFiles[0];
    check(file && read().activeThreadId === null, 'missing-local-file');
    if (route === 'picker') {
      const before = read();
      const candidate = conversationTarget('codex', before.activeAgentId, {
        agents: before.cuemeshAgents, runtimes: before.cuemeshRuntimes,
      }, false);
      const target = before.threads.find(thread => thread.cuemeshSessionId === existing.id);
      check(candidate && target, 'target-unavailable');
      const revision = client.getConnectionRevision();
      const resume = engineOwner(target, 'codex', revision);
      check(await openRuntimeConversation(candidate, client, read,
        () => revision === client.getConnectionRevision(), { resume }), 'unconfirmed-resume');
    } else if (route === 'sidebar') {
      await read().selectAgent('codex');
    } else if (route === 'sync') {
      localStorage.setItem(WORKBENCH_PREFS, JSON.stringify({ ...preferences, activeAgentId: 'codex' }));
      await read().bootstrapEcosystem();
    } else {
      await read().createNewThread('workbuddy');
    }
    const destination = owner();
    check(destination.sessionId && (route === 'new-chat'
      ? destination.agentId === 'workbuddy' && destination.sessionId !== existing.id
      : destination.agentId === 'codex' && destination.sessionId === existing.id), 'wrong-destination');
    check(!read().composerText && !read().pendingFiles.length, 'input-crossed-session');
    if (!selected || route === 'new-chat') selected = await select(route === 'new-chat' ? 'workbuddy' : 'codex');
    stage = 'draft-' + route;
    await read().navigateBack();
    check(active()?.isDraft && active()?.agentId === 'workbuddy' && read().composerText === note &&
      read().pendingFiles.length === 1 && read().pendingFiles[0].id === file.id, 'lost-local-input');
    await read().navigateForward();
    const catalog = read().modelCatalog;
    check(owner().sessionId === destination.sessionId && !read().composerText && !read().pendingFiles.length &&
      !catalog.unconfirmed && catalog.currentModel === selected.model && catalog.currentEffort === selected.effort,
      'wrong-restored-target');
    check(!(await client.getSessionMessages(destination.sessionId)).messages.length &&
      !(await client.listRuns()).length && runRequests === 0, 'unexpected-send');
    report({ stage, restored: true, attachmentRestored: true, modelConfirmed: true, submitted: 0 });
  }
  check((await client.listSessions()).length === 2, 'unexpected-session');
}

async function run() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const { origin, token } = input;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && /^[a-f0-9]{64}$/.test(token), 'invalid-endpoint');
  // Refuse ambient service discovery. All permitted HTTP requests go to the real bound router.
  const transport = globalThis.fetch;
  globalThis.fetch = async (request, init) => {
    const url = new URL(request instanceof Request ? request.url : String(request));
    if (url.origin !== origin) throw new ContractError('outside-test-instance');
    if (init?.method === 'POST' && url.pathname.endsWith('/runs')) {
      runRequests++;
      if (input.codebuddy && (runRequests > 1 || read().pendingModelWrite || read().modelCatalog.unconfirmed)) {
        throw new ContractError('unexpected-dispatch');
      }
    }
    const t = performance.now();
    const response = await transport(request, { ...init, redirect: 'error' });
    if (input.codebuddy && (url.pathname.endsWith('/acp-options') ||
        (init?.method === 'POST' && url.pathname.endsWith('/runs')))) {
      console.error(JSON.stringify({ stage, route: url.pathname.endsWith('/runs') ? 'run' : 'options',
        method: init?.method ?? 'GET', status: response.status, elapsedMs: Math.round(performance.now() - t) }));
    }
    return response;
  };
  const identity = await fetch(origin + '/api/v1/daemon/status', {
    headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(5000),
  }).then(r => r.json());
  check(identity.instance_id === input.instance && identity.pid === input.pid, 'wrong-server');
  client.setEndpoint(origin, token, origin);
  stage = 'scheduler';
  const health = await checkScheduler(client, input.instance);
  report({ stage, state: health.state });
  stage = 'service';
  check((await client.listSessions()).length === 0, 'not-isolated');
  const actors: Actor[] = input.codebuddy ? ['codebuddy'] : ['workbuddy', 'codex'];
  const directory = await readRuntimeDirectory(client, actors, () => true);
  check(directory, 'probe-timeout');
  for (const actor of actors) {
    const rows = directory.agents.filter(a => a.id === actor);
    const capability = directory.inventory.runtimeDiscovery?.find(row => row.id === actor);
    const registered = directory.inventory.runtimes.find(r => r.agent_id === actor);
    const selectable = rows.length === 1 && rows[0].available && rows[0].can_chat &&
      rows[0].enabled !== false && registered?.entrypoints?.acp?.available === true &&
      registered.access_mode !== 'disabled';
    report({ stage: 'connect-' + actor, registered: !!registered, available: !!selectable,
      state: capability?.availability ?? 'unknown', pending: !!rows[0]?.available_pending,
      localCommand: registered?.entrypoints?.acp?.transport === 'command',
      localCodingProfile: actor === 'codebuddy' && registered?.provider === 'workbuddy' && registered.type === 'workbuddy' });
    check(selectable, actor + '-unavailable');
  }
  if (input.drafts) {
    check(!input.nonce && !input.codebuddy, 'drafts-require-no-generation');
    return exerciseDraftRoutes();
  }
  if (input.codebuddy) return codeBuddy(input);
  const initial = await client.createSession('workbuddy');
  stage = 'bootstrap';
  await read().bootstrapEcosystem();
  check(read().cuemeshOnline && read().bootstrapPhase === 'ready', 'client-offline');
  await read().selectThread(initial.id);
  check(owner().sessionId === initial.id && owner().agentId === 'workbuddy', 'missing-existing-thread');
  const left = await select('workbuddy');
  await checkPolicy('workbuddy');
  read().setComposerText('draft A');
  const second = await change('codex', true);
  check(read().composerText === 'draft A' && second !== left.session, 'text-not-copied');
  const right = await select('codex');
  await checkPolicy('codex');
  read().setComposerText('draft B');
  for (const side of [left, right]) {
    await change(side.actor, false, side.session);
    const live = read().modelCatalog;
    check(!live.unconfirmed && live.currentModel === side.model && live.currentEffort === side.effort, 'lost-selection');
    check(read().composerText === (side === left ? 'draft A' : 'draft B'), 'lost-draft');
    const history = await client.getSessionMessages(side.session);
    check(history.messages.length === 0, 'unexpected-send');
  }
  check((await client.listSessions()).length === 2, 'unexpected-session');
  report({ stage: 'roundtrip', restored: true, submitted: 0 });
  const plans = [];
  for (const side of [left, right]) plans.push({ side, proof: await preflight(side) });
  if (!input.nonce) {
    for (const { side, proof } of plans) inspectFromAgent(input, side, proof);
    exerciseControl(input, [left, right, left]);
  }
  if (input.nonce) {
    check(/^[a-f0-9]{24}$/.test(input.nonce), 'invalid-echo');
    const failures = [];
    for (const { side, proof } of plans) {
      try {
        const marker = 'DCC_' + input.nonce + '_' + side.actor;
        await echoOnce(side, 'Reply with exactly ' + marker + '. Plain text only. Do not use tools.', marker, proof);
      } catch (error) {
        failures.push({ stage, reason: reasonOf(error) });
      }
    }
    if (failures.length) {
      results.push({ failures });
      throw new ContractError('echo-incomplete');
    }
  }
}

function reasonOf(error: unknown) {
  if (error instanceof ContractError) return error.message;
  if (error instanceof SessionOperationError) return error.operation + '-' + error.code;
  return /CueMesh HTTP (\d+)/.exec(String(error))?.[0] ?? 'unexpected-error';
}

run().then(() => {
  console.log(JSON.stringify({ ok: true, results }));
  process.exit(0);
}).catch(error => {
  const reason = reasonOf(error);
  console.error(JSON.stringify({ ok: false, stage, reason, results }));
  process.exit(1);
});
