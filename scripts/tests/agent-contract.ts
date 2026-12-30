// No render tree or test doubles. The launcher owns an ephemeral service, not a user's chat.
import { spawnSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { agentSession, checkScheduler, replyForRun, SessionOperationError } from '../../src/api/agentSession';
import { readFileSync } from 'node:fs';
import { setTimeout as wait } from 'node:timers/promises';
import { cuemeshClient as client } from '../../src/api/cuemeshClient';
import { useWorkbenchStore as store } from '../../src/stores/useWorkbenchStore';
import { engineOwner } from '../../src/stores/engineSelection';
import { conversationTarget, openRuntimeConversation, runtimePeer } from '../../src/windows/main/composer/runtimeConversation';
import { readRuntimeDirectory } from '../../src/windows/main/composer/runtimeDiscovery';
import { effortScale } from '../../src/lib/effortScale';
import { useSessionPolicyStore as permissions } from '../../src/stores/sessionPolicy';
import { nativePolicyIssue } from '../../src/api/sessionPolicy';

type Actor = 'workbuddy' | 'codex';
const actors: Actor[] = ['workbuddy', 'codex'];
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
  if (model !== catalog.currentModel) await read().selectModelOption(model);
  const next = read().modelCatalog;
  check(!next.unconfirmed && next.currentModel === model, 'model-not-confirmed');
  const { levels } = effortScale(next.efforts);
  const choice = levels.find(row => row.value !== next.currentEffort);
  if (choice && !next.effortReadOnly) await read().selectEffortOption(choice.value);
  const confirmed = await client.discoverModelCatalog(actor, session);
  check(!confirmed.unconfirmed && confirmed.currentModel === model &&
    confirmed.currentEffort === read().modelCatalog.currentEffort &&
    (!choice || next.effortReadOnly || confirmed.currentEffort === choice.value), 'provider-mismatch');
  report({ stage, models: confirmed.models.length, levels: levels.length, confirmed: true });
  return { session, actor, model, effort: confirmed.currentEffort };
}

async function checkPolicy(actor: Actor) {
  stage = 'policy-' + actor;
  const scope = { agentId: actor, sessionId: owner().sessionId!, connectionRevision: client.getConnectionRevision() };
  const state = await permissions.getState().load(scope);
  check(state.policy, 'policy-' + (state.error ?? state.status));
  if (state.policy.sync_state === 'unsupported') {
    check(actor === 'workbuddy' && !state.canSave && !state.choices.length, 'unavailable-policy');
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
  check(proof.revision === state.policy.revision + 1 && proof.desired?.permission_mode === 'plan' &&
    proof.configured?.sandbox === 'read-only' && !nativePolicyIssue(proof), 'invalid-policy-readback');
  report({ stage, state: proof.sync_state, effective: proof.effective?.sandbox ?? null });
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
  } else {
    check(snapshot.policy.state === 'unsupported' && !snapshot.policy.canRestrict &&
      snapshot.nativeMode && ['plan', 'read-only'].includes(snapshot.nativeMode.current), 'mode-not-restored');
  }
  report({ stage, permission: snapshot.policy.state, nativeMode: snapshot.nativeMode?.current ?? null,
    modelConfirmed: true });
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
  const accepted = await api.submit(prompt, requestId, side.model, proof.revision, proof.expectedMode);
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
      return;
    }
    await wait(1000);
  }
  throw new ContractError('receipt-timeout');
}

function inspectFromAgent(input: { origin: string; instance: string; token: string }, side: Selected) {
  stage = 'agent-cli-' + side.actor;
  const run = spawnSync(process.execPath, ['node_modules/vite-node/vite-node.mjs', 'scripts/agent-session.ts'], {
    windowsHide: true, encoding: 'utf8', timeout: 30_000,
    input: JSON.stringify({ origin: input.origin, token: input.token, instanceId: input.instance,
      sessionId: side.session, agentId: side.actor, operation: 'inspect' }),
  });
  if (run.error || run.signal) {
    const code = (run.error as NodeJS.ErrnoException | undefined)?.code;
    throw new ContractError('inspect-' + (code ?? run.signal));
  }
  const result = JSON.parse(run.stdout?.trim().split('\n').at(-1) || '{}');
  check(run.status === 0 && result.ok, 'inspect-' + (result.code ?? ('exit-' + run.status)));
  check(result.result.sessionId === side.session && result.result.agentId === side.actor &&
    result.result.model === side.model && result.result.scheduler === 'advancing' &&
    result.result.effort === (side.effort || null), 'inspect-mismatch');
  check(result.result.activity === 'idle' && (side.actor === 'workbuddy'
    ? ['plan', 'read-only'].includes(result.result.nativeMode?.current)
    : result.result.policy?.configured === 'read-only'), 'permission-mismatch');
  report({ stage, confirmed: true, models: result.result.models.length,
    nativeMode: result.result.nativeMode?.current ?? null });
}

async function run() {
  const input = JSON.parse(readFileSync(0, 'utf8'));
  const { origin, token } = input;
  check(/^http:\/\/127\.0\.0\.1:\d+$/.test(origin) && /^[a-f0-9]{64}$/.test(token), 'invalid-endpoint');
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
      state: capability?.availability ?? 'unknown', pending: !!rows[0]?.available_pending });
    check(selectable, actor + '-unavailable');
  }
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
  if (!input.nonce) for (const side of [left, right]) inspectFromAgent(input, side);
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
