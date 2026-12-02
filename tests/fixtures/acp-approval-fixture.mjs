import readline from 'node:readline';

const sessionId = 'fixture-session';
let pendingPrompt;
const send = (value) => process.stdout.write(`${JSON.stringify(value)}\n`);
const chunk = (text) => send({ jsonrpc: '2.0', method: 'session/update', params: {
  sessionId, update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
} });

const input = readline.createInterface({ input: process.stdin });
input.on('close', () => process.exit(0));
input.on('line', (line) => {
  const message = JSON.parse(line);
  if (message.method === 'initialize') {
    send({ jsonrpc: '2.0', id: message.id, result: { protocolVersion: 1, agentCapabilities: {} } });
  } else if (message.method === 'session/new') {
    send({ jsonrpc: '2.0', id: message.id, result: { sessionId } });
  } else if (message.method === 'session/prompt') {
    pendingPrompt = message.id;
    chunk('first ');
    send({ jsonrpc: '2.0', id: 'fixture-permission', method: 'session/request_permission', params: {
      sessionId, toolCall: { title: 'Inspect fixture', kind: 'read' },
      options: [
        { optionId: 'allow', name: 'Allow once', kind: 'allow_once' },
        { optionId: 'reject', name: 'Reject', kind: 'reject_once' },
      ],
    } });
  } else if (message.id === 'fixture-permission' && pendingPrompt !== undefined) {
    if (message.result?.outcome?.optionId === 'allow') chunk('second');
    send({ jsonrpc: '2.0', id: pendingPrompt, result: { stopReason: 'end_turn' } });
    pendingPrompt = undefined;
  }
});
