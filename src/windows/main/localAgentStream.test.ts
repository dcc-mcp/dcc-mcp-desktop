import { describe, expect, it, vi } from 'vitest';
import { publicAgentText, readLocalAgentReply } from './localAgentStream';

const stream = (body: string | ReadableStream<Uint8Array>) =>
  new Response(body, { headers: { 'Content-Type': 'text/event-stream; charset=utf-8' } });

describe('local agent public reply', () => {
  it('keeps nested and partial private blocks out of restored replies', () => {
    expect(publicAgentText('A<analysis>private<think>also private</think>hidden</analysis>B')).toBe('AB');
    expect(publicAgentText('A<THINK>pending</analysis>more')).toBe('A');
    expect(publicAgentText('A<thinking private')).toBe('A');
    expect(publicAgentText('A < B > C')).toBe('A < B > C');
  });

  it('does not consume a text event position for ignored metadata', async () => {
    const frames = 'id: 31\nevent: metadata\ndata: {}\n\nid: 31\ndata: {"content":"yes"}\n\ndata: [DONE]\n\n';
    await expect(readLocalAgentReply(stream(frames))).resolves.toBe('yes');
  });

  it('decodes byte splits and multiline CRLF events without publishing metadata or merging equal deltas', async () => {
    const bytes = new TextEncoder().encode([
      ': keep-alive', 'retry: 1000', '',
      'event: metadata', 'data: {"content":"private metadata"}', '',
      'event: reasoning', 'data: private reasoning', '',
      'data: {"type":"reasoning","content":"private thought"}', '',
      'data: {"choices":[{"delta":{"role":"tool","content":"private log"}}]}', '',
      'data: {"choices":[{"delta":{"reasoning_content":"private"}}]}', '',
      'id: opaque', 'data: {"id":"same","choices":[', 'data: {"delta":{"content":"画🤝"}}]}', '',
      'id: opaque', 'data: {"content":"replay"}', '',
      'data: {"id":"same","choices":[{"delta":{"content":"画🤝"}}]}', '',
      'data: {"id":"same","choices":[{"delta":{"content":"画🤝"}}]}', '',
      'data: [DONE]', '', '',
    ].join('\r\n'));
    const response = stream(new ReadableStream({
      start(controller) {
        for (const byte of bytes) controller.enqueue(Uint8Array.of(byte));
        controller.close();
      },
    }));
    const updates: string[] = [];
    await expect(readLocalAgentReply(response, text => updates.push(text))).resolves.toBe('画🤝画🤝画🤝');
    expect(updates).toEqual(['画🤝', '画🤝画🤝', '画🤝画🤝画🤝']);
  });

  it('stops at the terminal marker even when the connection stays open', async () => {
    const cancel = vi.fn();
    const response = stream(new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode('data: {"content":"done"}\n\ndata: [DONE]\n\ndata: {"content":"late"}\n\n'));
      },
      cancel,
    }));
    await expect(readLocalAgentReply(response)).resolves.toBe('done');
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.body.locked).toBe(false);
  });

  it.each([
    '',
    'data: {"choices":[{"delta":{"content":"truncated',
    'event: error\ndata: private details\n\n',
    'data: {"error":{"message":"private details"},"content":"private"}\n\n',
    'data: {"choices":[{"finish_reason":"length"}]}\n\ndata: [DONE]\n\n',
    'data: {"type":"response.incomplete","content":"private"}\n\n',
    'data: {"content":"private"\n\n',
  ])('rejects interrupted streams without discarding partial output (%#)', async suffix => {
    const updates: string[] = [];
    const response = stream('data: {"content":"published"}\n\n' + suffix);
    await expect(readLocalAgentReply(response, text => updates.push(text))).rejects.toThrow('Incomplete agent reply');
    expect(updates).toEqual(['published']);
  });

  it('accepts an explicit stop or final message even without a DONE marker', async () => {
    const partial = 'data: {"choices":[{"delta":{"content":"initial"}}]}\n\n';
    const snapshot = 'data: {"choices":[{"message":{"role":"assistant","content":"final"}}]}\n\n';
    await expect(readLocalAgentReply(stream(partial + snapshot))).resolves.toEqual('final');
    await expect(readLocalAgentReply(stream(partial + snapshot + partial + 'data: [DONE]\n\n'))).resolves.toEqual('final');
    await expect(readLocalAgentReply(stream(partial + 'data: {"choices":[{"finish_reason":"stop"}]}\n\n')))
      .resolves.toEqual('initial');
  });

  it('retains plain text formatting and reads only public JSON content', async () => {
    const plain = '  First line\n    code\n\n最后一行\n';
    await expect(readLocalAgentReply(new Response(plain))).resolves.toBe(plain);
    await expect(readLocalAgentReply(Response.json({ content: plain, reasoning: 'private' }))).resolves.toBe(plain);
    await expect(readLocalAgentReply(new Response(JSON.stringify({ choices: [{ message: { content: plain } }] }, null, 2))))
      .resolves.toBe(plain);
  });

  it('recognizes mislabeled event streams without treating Markdown links as JSON', async () => {
    const sse = ': heartbeat\nid: 1\ndata: {"content":"hello","reasoning":"private"}\n\ndata: [DONE]\n\n';
    await expect(readLocalAgentReply(new Response(sse))).resolves.toBe('hello');
    const link = '[scene](https://example.invalid/)\n\nReview';
    await expect(readLocalAgentReply(new Response(link))).resolves.toBe(link);
  });

  it('keeps analysis channels and split private blocks out of every published update', async () => {
    const frames = [
      { choices: [{ delta: { channel: 'analysis', content: 'private' } }] },
      { content: 'before <think>private' }, { content: ' thoughts' }, { content: '</think>after' },
    ];
    const updates: string[] = [];
    const response = stream(new ReadableStream({
      start(controller) {
        for (const frame of frames) controller.enqueue(new TextEncoder().encode('data: ' + JSON.stringify(frame) + '\n\n'));
        controller.enqueue(new TextEncoder().encode('data: [DONE]\n\n'));
        controller.close();
      },
    }));
    await expect(readLocalAgentReply(response, text => updates.push(text))).resolves.toBe('before after');
    expect(updates[0]).toBe('before ');
    expect(updates.join('')).not.toMatch(/private|think|thoughts/);
  });

  it('keeps published text from an incomplete non-streaming response', async () => {
    const response = Response.json({ choices: [{ message: { content: 'partial' }, finish_reason: 'length' }] });
    const onText = vi.fn();
    await expect(readLocalAgentReply(response, onText)).rejects.toThrow('Incomplete agent reply');
    expect(onText).toHaveBeenCalledWith('partial', true);
  });

  it('does not echo errors, empty output, malformed JSON or private fields', async () => {
    for (const response of [
      new Response('private', { status: 500 }),
      new Response('Error: private provider details'),
      new Response('HTTP 503 Service Unavailable: private'),
      Response.json({ choices: [{ message: { content: 'private' }, finish_reason: 'error' }] }),
      new Response('private', { headers: { 'Content-Type': 'application/json' } }),
      Response.json({ error: { message: 'private' }, content: 'private' }),
      Response.json({ choices: [{ message: { reasoning: 'private', tool_calls: ['private'] } }] }),
      stream('event: ping\ndata: private\n\ndata: [DONE]\n\n'),
    ]) {
      const onText = vi.fn();
      await expect(readLocalAgentReply(response, onText)).rejects.toThrow(/^(Incomplete agent reply|Agent request failed)$/);
      expect(onText).not.toHaveBeenCalled();
    }
  });
});
