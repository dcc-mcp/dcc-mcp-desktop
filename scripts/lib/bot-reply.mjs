// Only the admission receipt identifies this turn. A binding's lastRunId is
// display metadata and can advance while other authorized turns are running.
const bindingFields = [
  'id', 'replyRevision', 'platform', 'agentId', 'cuemeshChannelId', 'appId',
  'webhookUrl', 'secretSign', 'verificationToken',
];

const platforms = new Set(['feishu', 'dingtalk', 'wecom', 'wechat', 'webhook']);
const sessionId = 'personal_voxy-lead';
const validId = (id) => typeof id === 'string' && id.isWellFormed() &&
  id.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(id);

function uniqueBinding(rows, id) {
  const matches = rows.filter((row) => row?.id === id);
  return matches.length === 1 ? matches[0] : null;
}

// Select from the local grant before awaiting the request body. Discovery
// describes channels but cannot authorize this bridge to use a destination.
export function resolveBotCallback(rows, id, action) {
  const binding = uniqueBinding(rows, id);
  if (!validId(id) || binding?.enabled !== true || !platforms.has(binding.platform) ||
      (binding.agentId != null && binding.agentId !== 'voxy-lead') ||
      (binding.sessionId != null && binding.sessionId !== sessionId) ||
      (action !== 'test' && action !== binding.platform + '/webhook')) {
    throw new Error('Bot binding unavailable');
  }
  return { ...binding };
}

export function assertBotEventOrigin(binding, payload) {
  // Explicit origin fields must agree with the local grant and with one another.
  const agrees = (expected, ...claims) => claims.every(value => value === undefined || value === expected);
  const chatId = payload.event?.message?.chat_id;
  const conversations = [payload.conversation_id, payload.conversationId, chatId]
    .filter(value => value !== undefined);
  if (!agrees(binding.platform, payload.platform, payload.source) ||
      !agrees(binding.id, payload.binding_id, payload.bindingId) ||
      (chatId !== undefined && binding.platform !== 'feishu') ||
      (binding.platform === 'feishu' && binding.appId && !agrees(binding.appId, payload.header?.app_id)) ||
      new Set(conversations).size > 1) {
    throw new Error('Inconsistent bot event origin');
  }
}

function currentBinding(rows, original) {
  if (original.enabled !== true) return null;
  const current = uniqueBinding(rows, original.id);
  return current?.enabled === true && bindingFields.every((key) => current[key] === original[key])
    ? current
    : null;
}

export function isBotBindingCurrent(binding, readBindings) {
  const current = currentBinding(readBindings(), binding);
  return current !== null && (current.sessionId == null || current.sessionId === sessionId);
}

export function botTurnRequest(binding, text, sender, conversationId, requestId, readBindings) {
  if (!isBotBindingCurrent(binding, readBindings) ||
      !validId(conversationId) || !validId(requestId) || typeof text !== 'string' || !text.trim()) {
    throw new Error('Bot request unavailable');
  }
  return {
    content: `[${binding.platform.toUpperCase()} · ${binding.botName} · @${sender}] ${text}`,
    source: binding.platform,
    context: {
      kind: 'channel',
      app: binding.platform,
      attrs: {
        bot_name: binding.botName, sender, binding_id: binding.id,
        conversation_id: conversationId, request_id: requestId,
      },
    },
    options: {},
  };
}

function matchesTurn(run, target) {
  return run?.id === target.runId &&
    run.session_id === target.sessionId &&
    (run.personal_session_id == null || run.personal_session_id === target.sessionId) &&
    run.agent_id === target.agentId &&
    run.source === target.platform &&
    run.context?.kind === 'channel' &&
    run.context.app === target.platform &&
    run.context.attrs?.binding_id === target.bindingId &&
    run.context.attrs?.request_id === target.requestId &&
    run.context.attrs?.conversation_id === target.conversationId;
}

const pending = new Set(['queued', 'running', 'retry_wait']);

function eligible(run) {
  return !run.needs_reconciliation && !run.original_outcome_unconfirmed &&
    (pending.has(run.status) || run.status === 'completed');
}

// Re-read after admission so that a slow response cannot restore a deleted
// binding, overwrite a replacement, or roll back unrelated changes.
export function recordBotTurn(binding, run, conversationId, requestId, readBindings, saveBindings) {
  const target = {
    runId: run?.id,
    sessionId,
    bindingId: binding.id,
    requestId,
    agentId: 'voxy-lead',
    platform: binding.platform,
    conversationId,
  };
  if (![target.runId, target.bindingId, requestId, conversationId].every(validId) ||
      (binding.sessionId != null && binding.sessionId !== target.sessionId) ||
      !matchesTurn(run, target)) {
    throw new Error('Invalid CueMesh bot run receipt');
  }
  const rows = readBindings();
  const current = currentBinding(rows, binding);
  if (!current || current.lastRunId === target.runId || !eligible(run)) return null;
  if (current.sessionId && current.sessionId !== target.sessionId) return null;
  const created = Date.parse(run.created_at);
  if (current.lastRunId === binding.lastRunId || created > Date.parse(current.lastTriggeredAt)) {
    current.sessionId = target.sessionId;
    current.lastRunId = target.runId;
    current.lastStatus = run.status;
    current.lastTriggeredAt = new Date(Number.isFinite(created) ? created : Date.now()).toISOString();
    saveBindings(rows);
  }
  if (binding.autoReply !== true || current.autoReply !== true || !current.webhookUrl) return null;
  return { ...target, binding: { ...binding } };
}

export async function followBotReply(target, {
  readBindings, readRun, deliver,
  wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  now = () => performance.now(),
}) {
  const deadline = now() + 90_000;
  const active = () => {
    const binding = currentBinding(readBindings(), target.binding);
    return binding?.autoReply === true && binding.sessionId === target.sessionId ? binding : null;
  };
  for (let attempt = 0; attempt < 90; attempt += 1) {
    await wait(1000);
    if (!active() || now() >= deadline) return;
    const run = await readRun(target.runId, Math.max(1, Math.ceil(deadline - now())));
    if (!matchesTurn(run, target) || !eligible(run)) return;
    if (pending.has(run.status)) continue;
    if (typeof run.output !== 'string' || !run.output.trim()) return;
    // No asynchronous work between checking the current grant and handing off.
    const binding = active();
    if (!binding || now() >= deadline) return;
    const receipt = await deliver(binding, run.output);
    // An in-flight request cannot be recalled. Its late response must not
    // confirm a replacement binding.
    if (!active() || now() >= deadline) return { delivered: false, reason: 'stale' };
    return receipt;
  }
}

// Webhook HTTP success alone does not establish platform acceptance.
export async function webhookReceipt(platform, response) {
  const httpStatus = response.status;
  if (!platforms.has(platform)) return { delivered: false, httpStatus };
  if (!response.ok || !['wecom', 'wechat'].includes(platform)) {
    return { delivered: response.ok, httpStatus };
  }
  const body = await response.json().catch(() => null);
  const accepted = body && (body.ok === undefined || body.ok === true) &&
    (body.success === undefined || body.success === true) &&
    (body.errcode === undefined || body.errcode === 0) && (body.ret === undefined || body.ret === 0);
  const messageId = body?.message_id;
  const confirmed = platform === 'wecom'
    ? body?.errcode === 0
    : (typeof messageId === 'string' && messageId.trim() !== '') ||
      (Number.isSafeInteger(messageId) && messageId > 0);
  return { delivered: Boolean(accepted && confirmed), httpStatus };
}
