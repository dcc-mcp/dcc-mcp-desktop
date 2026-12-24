import readline from 'node:readline';

const sessionId = 'fixture-session';
const requestPermission = process.argv.includes('--request-permission');
const cancellablePrompt = process.argv.includes('--cancellable-prompt');
const ignoreCancel = process.argv.includes('--ignore-cancel');
let promptCount = 0;
let pendingPromptId;
let awaitingPermissionId;
let turnCancelled = false;

function send(message) {
  process.stdout.write(`${JSON.stringify(message)}\n`);
}

function sendChunk(text) {
  send({
    jsonrpc: '2.0',
    method: 'session/update',
    params: {
      sessionId,
      update: {
        sessionUpdate: 'agent_message_chunk',
        content: { type: 'text', text },
      },
    },
  });
}

const input = readline.createInterface({ input: process.stdin });
input.on('close', () => process.exit(0));
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id: message.id,
      result: {
        protocolVersion: 1,
        agentCapabilities: { mcpCapabilities: { http: true } },
      },
    });
    return;
  }
  if (message.method === 'session/new') {
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId } });
    return;
  }
  if (message.method === 'session/cancel') {
    if (ignoreCancel || pendingPromptId === undefined) return;
    if (awaitingPermissionId !== undefined) {
      turnCancelled = true;
      return;
    }
    const id = pendingPromptId;
    pendingPromptId = undefined;
    send({ jsonrpc: '2.0', id, result: { stopReason: 'cancelled' } });
    return;
  }
  if (message.method === undefined && awaitingPermissionId !== undefined && message.id === awaitingPermissionId) {
    const promptId = pendingPromptId;
    const outcome = message.result?.outcome;
    awaitingPermissionId = undefined;
    pendingPromptId = undefined;
    if (promptId === undefined) return;
    if (turnCancelled || outcome?.outcome === 'cancelled') {
      turnCancelled = false;
      sendChunk('permission cancelled');
      send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'cancelled' } });
      return;
    }
    if (outcome?.outcome === 'selected' && outcome?.optionId === 'allow_once') {
      sendChunk('permission approved');
    } else if (outcome?.outcome === 'selected' && outcome?.optionId === 'reject_once') {
      sendChunk('permission rejected');
    } else {
      sendChunk('permission unexpected');
    }
    send({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } });
    return;
  }
  if (message.method === 'session/prompt') {
    if (process.argv.includes('--stall-prompt')) return;
    promptCount += 1;
    if (requestPermission && (!cancellablePrompt || promptCount === 1)) {
      pendingPromptId = message.id;
      awaitingPermissionId = 'fixture-permission-1';
      turnCancelled = false;
      send({
        jsonrpc: '2.0',
        id: awaitingPermissionId,
        method: 'session/request_permission',
        params: {
          sessionId,
          toolCall: {
            toolCallId: 'tool-1',
            title: 'Execute fixture mutation',
            kind: 'execute',
          },
          options: [
            { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
            { optionId: 'reject_once', name: 'Reject once', kind: 'reject_once' },
          ],
        },
      });
      return;
    }
    if (cancellablePrompt && promptCount === 1) {
      pendingPromptId = message.id;
      return;
    }
    sendChunk('fixture response');
    send({ jsonrpc: '2.0', id: message.id, result: { stopReason: 'end_turn' } });
  }
});
