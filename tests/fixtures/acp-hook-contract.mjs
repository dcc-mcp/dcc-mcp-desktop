import { createInterface } from 'node:readline';

const mode = process.argv[2];
const sessionId = `fixture-${mode}`;
const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
createInterface({ input: process.stdin }).on('line', (line) => {
  const request = JSON.parse(line);
  if (request.method === 'initialize') {
    send({ jsonrpc: '2.0', id: request.id, result: { protocolVersion: 1 } });
  } else if (request.method === 'session/new') {
    send({ jsonrpc: '2.0', id: request.id, result: { sessionId } });
  } else if (request.method === 'session/prompt') {
    if (mode === 'blocked') {
      send({ jsonrpc: '2.0', id: request.id, error: { code: -32000,
        message: 'UserPromptSubmit operation blocked by hook: fixture' } });
      return;
    }
    if (mode === 'warning') {
      process.stderr.write('fixture: non-blocking hook warning\n');
      send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId,
        update: { sessionUpdate: 'tool_call_update', toolCallId: 'fixture-hook', status: 'completed',
          _meta: { hookEvent: 'UserPromptSubmit', exitCode: 1, blocking: false } } } });
    }
    const text = mode === 'text' ? 'UserPromptSubmit operation blocked by hook: fixture' : 'fixture response';
    send({ jsonrpc: '2.0', method: 'session/update', params: { sessionId,
      update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } } } });
    send({ jsonrpc: '2.0', id: request.id, result: { stopReason: 'end_turn' } });
  }
});
