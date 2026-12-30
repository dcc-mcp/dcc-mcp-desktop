import { act, createElement } from 'react';
import { create } from 'react-test-renderer';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { linkedDcc } from './linkedDcc.js';
import { connectLinkedInput, currentLinkedInput, requiresLinkedInput, useLinkedInput } from './linkedInput.js';

const origin = 'http://127.0.0.1:49284';
const instanceId = '4a56003c-529b-4c04-94e0-9e86f33949af';
const hostPid = 4172;
const url = origin + '/?workbench=personal&surface=auroraview&dcc=maya&instanceId=' + instanceId + '&dccPid=' + hostPid;
const parents = ['https://auroraview.localhost', 'https://dcc-assistant-preview.localhost'];
const features = { folder: true, languages: ['zh-CN', 'en-US'] };
const links = { ...features, links: ['revealFile', 'selectObject'] };
const path = 'D:\\项目\\shot 01\\render.png';
const scene = 'D:/项目/shot 01/scene.MB';
const object = '|root|hero:rig:arm_01';
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
type Input = NonNullable<ReturnType<typeof useLinkedInput>>;
let input: Input | null;
let view: ReturnType<typeof create>;
let release: (() => void) | undefined;

function Probe() {
  input = useLinkedInput();
  return null;
}

function channel(app = 'maya') {
  const parent = { postMessage: vi.fn() };
  const child = Object.assign(new EventTarget(), { location: new URL(url.replace('dcc=maya', 'dcc=' + app)), parent, top: parent });
  const port = Object.assign(new EventTarget(), {
    postMessage: vi.fn(), close: vi.fn(), onmessage: null as ((event: unknown) => void) | null,
  });
  const focus = vi.fn(() => true);
  const activation = { isActive: true };
  vi.stubGlobal('window', child);
  vi.stubGlobal('document', Object.assign(new EventTarget(), { visibilityState: 'visible', hasFocus: focus }));
  vi.stubGlobal('navigator', { userActivation: activation });
  const panel = linkedDcc()!;
  const connect = () => act(() => { release = connectLinkedInput(panel); });
  connect();
  const hello = parent.postMessage.mock.lastCall![0];
  function answer(change = {}, envelope = {}) {
    const message = Object.assign(new Event('message'), {
      data: { ...hello, type: 'dcc-buddy:workbench-connected', capabilities: features, ...change },
      source: parent, origin: parents[0], ports: [port], ...envelope,
    });
    Object.defineProperty(message, 'isTrusted', { value: true });
    act(() => { child.dispatchEvent(message); });
  }
  const last = () => port.postMessage.mock.lastCall![0];
  const send = (data: unknown, isTrusted = true) => port.onmessage?.({ data, isTrusted, ports: [] });
  const reply = (value: unknown) => send({ id: last().id, ok: true, value });
  function click<T>(action: () => T, { trusted = true, button = 0, detail = 1, view = child, ctrlKey = false } = {}) {
    const event = Object.assign(new Event('click'), { button, detail, view, ctrlKey });
    // Node clears currentTarget after its first listener. DOM dispatch retains
    // a current target in the subsequent control handler, then clears it.
    let dispatching = true;
    Object.defineProperties(event, {
      isTrusted: { value: trusted },
      currentTarget: { get: () => dispatching ? child : null },
    });
    let result: T;
    child.addEventListener('click', () => { result = action(); }, { once: true });
    child.dispatchEvent(event);
    dispatching = false;
    return result!;
  }
  return { parent, child, focus, port, activation, hello, answer, connect, last, reply, send, click };
}

function speech() {
  const controller = new AbortController();
  const options = {
    language: 'zh-CN' as const, signal: controller.signal, onPreview: vi.fn(), onFinal: vi.fn(),
    onCancel: vi.fn(), onError: vi.fn(),
  };
  return { controller, options };
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true);
  act(() => { view = create(createElement(Probe)); });
});

afterEach(() => {
  act(() => { view.unmount(); release?.(); });
  release = undefined;
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it.each(parents)('connects once to the exact parent %s with a fresh draft identity', parentOrigin => {
  const { parent, hello, answer, port } = channel();
  expect(requiresLinkedInput()).toBe(true);
  expect(hello).toEqual({ type: 'dcc-buddy:workbench-connect', version: 1, instanceId, hostPid, frameId: expect.stringMatching(uuid) });
  expect(parent.postMessage.mock.calls).toEqual(parents.map(origin => [hello, origin]));
  expect(input).toBeNull();
  answer({}, { origin: parentOrigin });
  expect(input?.capabilities).toEqual(features);
  expect(currentLinkedInput()).toBe(input);
  expect(input!.capabilities).not.toHaveProperty('links');
  expect(Object.keys(input!).sort()).toEqual(['capabilities', 'pickFolder', 'revealFile', 'selectObject', 'startDictation']);
  expect(port.postMessage).not.toHaveBeenCalled();
  const original = input;
  answer({ capabilities: { folder: false, languages: [] } });
  expect(input).toBe(original);
});

it.each([[], ['revealFile'], ['selectObject'], ['selectObject', 'revealFile']].map(links => ({ links })))(
  'exposes the exact frozen link subset $links only while the verified panel is current', ({ links }) => {
    const { answer, child } = channel();
    expect(currentLinkedInput()).toBeNull();
    answer({ capabilities: { ...features, links } });
    const linked = currentLinkedInput();
    expect(linked).toBe(input);
    expect(linked?.capabilities).toEqual({ ...features, links });
    expect(Object.isFrozen(linked!.capabilities.links)).toBe(true);
    child.location.search += '&other=true';
    expect(currentLinkedInput()).toBeNull();
  },
);

it('requires the exact source, origin, single port, version, frame and capability schema', () => {
  const { answer, port } = channel();
  for (const envelope of [
    { source: {} }, { origin: 'https://auroraview.localhost.example' }, { origin: 'null' },
    { ports: [] }, { ports: [port, port] },
  ]) answer({}, envelope);
  for (const change of [
    { version: 2 }, { hostPid: hostPid + 1 }, { instanceId: 'other' }, { frameId: crypto.randomUUID() },
    { type: 'dcc-buddy:workbench-ready' }, { grant: 'invalid' }, { capabilities: { ...features, command: 'other' } },
    { capabilities: { folder: 1, languages: [] } }, { capabilities: { folder: true, languages: ['other'] } },
    { capabilities: { folder: true, languages: ['zh-CN', 'zh-CN'] } },
    ...[null, undefined, 'revealFile', [null], ['openFile'], ['selectObject', 'selectObject'],
      ['revealFile', 'start'], Array(1)].map(links => ({ capabilities: { ...features, links } })),
    { capabilities: { ...features, links: ['revealFile'], grant: 'invalid' } },
  ]) answer(change);
  expect(input).toBeNull();
  expect(port.onmessage).toBeNull();
  act(() => { vi.advanceTimersByTime(15_001); });
  answer();
  expect(input).toBeNull();
});

it('sends only the two typed requests and resolves to void on exact native readback', async () => {
  const { answer, last, reply, click, port } = channel();
  answer({ capabilities: links });
  const linked = currentLinkedInput()!;
  expect(typeof linked.revealFile).toBe('function');
  expect(typeof linked.selectObject).toBe('function');
  expect(linked.capabilities.links?.includes('revealFile')).toBe(true);
  const revealed: Promise<void> = click(() => linked.revealFile(path));
  expect(last()).toEqual({ id: expect.stringMatching(uuid), input: { action: 'revealFile', path } });
  const first = last().id;
  reply({ action: 'revealFile', revealed: true });
  await expect(revealed).resolves.toBeUndefined();
  // Native keyboard activation of a button dispatches a trusted click with detail zero.
  const selected: Promise<void> = click(() => linked.selectObject(scene, object), { detail: 0 });
  expect(last()).toEqual({ id: expect.stringMatching(uuid), input: { action: 'selectObject', scene, object } });
  expect(last().id).not.toBe(first);
  reply({ action: 'selectObject', selected: object });
  await expect(selected).resolves.toBeUndefined();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});

it('refuses unsafe paths and non-literal scene nodes before messaging the parent', async () => {
  const { answer, port, click } = channel();
  answer({ capabilities: links });
  const linked = currentLinkedInput()!;
  for (const file of [
    '', 'C:/', 'C:relative.ma', 'file:///C:/a.ma', '\\\\?\\C:\\a.ma', '\\\\server\\share\\a.ma',
    'D:/a/../b.ma', 'D:/a/./b.ma', 'D:/a//b.ma', 'D:/a /b.ma', 'D:/ b.ma', 'D:/a./b.ma',
    'D:/NUL.txt', 'D:/Lpt².ma', 'D:/ConIn$.ma', 'D:/com0.ma', 'D:/aux .ma', 'D:/file:stream.ma',
    'D:/a|"b.ma', "D:/a'b.ma", 'D:/a?b.ma', 'D:/a*b.ma', 'D:/a\u0085.ma', 'D:/a\ud800.ma',
    'D:/a\u202eb.ma', 'D:/a\n.ma', 'D:/' + '场'.repeat(340) + '.ma',
    'D:/CLOCK$.ma', 'D:/a\\b.ma', 'D:/a\u00a0b.ma', 'D:/%2e%2e/a.ma', 'D:/…/shot.ma',
  ]) {
    await expect(click(() => linked.revealFile(file))).rejects.toThrow('Workbench input unavailable');
    await expect(click(() => linked.selectObject(file, object))).rejects.toThrow('Workbench input unavailable');
  }
  for (const file of ['C:/a.ma.exe', 'C:/.mb', 'C:/a.mb/scene', 'C:/a.txt']) {
    await expect(click(() => linked.selectObject(file, object))).rejects.toThrow();
  }
  for (const node of ['', 'x'.repeat(257), 'a b', 'a.b', 'a[0:4]', 'a*', 'a?', 'a|b', '|a||b',
    'a::b', 'a:', ':a', 'a:1', '1', '|', '||a', '|a|', 'a;quit', 'a()', 'a\n', '节点']) {
    await expect(click(() => linked.selectObject(scene, node))).rejects.toThrow();
  }
  expect(port.postMessage).not.toHaveBeenCalled();
});

it('requires a fresh, unmodified, trusted click in the active child for each link', async () => {
  const { answer, click, port, focus, activation, child } = channel();
  answer({ capabilities: links });
  const reveal = () => currentLinkedInput()!.revealFile(path);
  const denied = (value: Promise<void>) => expect(value).rejects.toThrow('Workbench input unavailable');
  // Even a rejected first attempt spends this click.
  const attempts = click(() => [currentLinkedInput()!.selectObject(scene, '*'), reveal()]);
  await Promise.all(attempts.map(denied));
  await denied(reveal());
  await denied(click(async () => { await Promise.resolve(); return reveal(); }));
  activation.isActive = false;
  await denied(click(reveal));
  activation.isActive = true;
  focus.mockReturnValue(false);
  await denied(click(reveal));
  focus.mockReturnValue(true);
  Object.assign(document, { visibilityState: 'hidden' });
  await denied(click(reveal));
  Object.assign(document, { visibilityState: 'visible' });
  for (const change of [{ trusted: false }, { button: 1 }, { view: Object.create(child) },
    { detail: 2 }, { ctrlKey: true }]) {
    const attempt = click(reveal, change);
    expect(port.postMessage).not.toHaveBeenCalled();
    await denied(attempt);
  }
});

it.each([undefined, [], ['revealFile'], ['selectObject']].map(allowed => ({ allowed })))(
  'refuses every link absent from the offer $allowed', async ({ allowed }) => {
    const { answer, click, port } = channel();
    answer({ capabilities: allowed ? { ...features, links: allowed } : features });
    const linked = currentLinkedInput()!;
    if (!allowed?.includes('revealFile')) await expect(click(() => linked.revealFile(path))).rejects.toThrow();
    if (!allowed?.includes('selectObject')) await expect(click(() => linked.selectObject(scene, object))).rejects.toThrow();
    expect(port.postMessage).not.toHaveBeenCalled();
  },
);

it('rejects Maya selection on a different verified host', async () => {
  const { answer, click, port } = channel('blender');
  answer({ capabilities: links });
  expect(currentLinkedInput()!.capabilities.links).toEqual(['revealFile']);
  await expect(click(() => currentLinkedInput()!.selectObject(scene, object))).rejects.toThrow();
  expect(port.postMessage).not.toHaveBeenCalled();
});

it('keeps the UTF-8 boundary and exact node spelling without normalizing or splitting targets', async () => {
  const { answer, click, last, reply } = channel();
  answer({ capabilities: links });
  const linked = currentLinkedInput()!;
  const file = 'C:/' + '场'.repeat(339) + 'x.ma';
  expect(new TextEncoder().encode(file)).toHaveLength(1024);
  for (const node of ['_root', 'ns:actor_01', '|grp|ns:a', 'x'.repeat(256)]) {
    const selected = click(() => linked.selectObject(file, node));
    expect(last().input).toEqual({ action: 'selectObject', scene: file, object: node });
    reply({ action: 'selectObject', selected: node });
    await expect(selected).resolves.toBeUndefined();
  }
  await expect(click(() => linked.revealFile(file + 'x'))).rejects.toThrow();
});

it('rejects mismatched, excessive or unconfirmed receipts without forwarding errors or retrying', async () => {
  const { answer, click, port, last, reply, send } = channel();
  answer({ capabilities: links });
  const linked = currentLinkedInput()!;
  const reveal = () => linked.revealFile(path);
  const select = () => linked.selectObject(scene, object);
  const revealed = { action: 'revealFile', revealed: true };
  const selected = { action: 'selectObject', selected: object };
  let count = 0;
  for (const [invoke, bad] of [
    [reveal, [null, true, selected, { revealed: true }, { ...revealed, revealed: 1 },
      { ...revealed, revealed: false }, { ...revealed, path }]],
    [select, [undefined, revealed, { selected: object }, { ...selected, selected: true },
      { ...selected, selected: 'arm_01' }, { ...selected, selected: object.toLowerCase() + 'x' }, { ...selected, scene }]],
  ] as const) {
    for (const value of bad) {
      const result = click(invoke);
      reply(value);
      await expect(result).rejects.toThrow(/^Workbench input unavailable$/);
      expect(port.postMessage).toHaveBeenCalledTimes(++count);
    }
  }
  const denied = click(reveal);
  send({ id: crypto.randomUUID(), ok: true, value: revealed });
  send({ id: last().id, ok: true, value: revealed }, false);
  send({ id: last().id, ok: false, error: 'private' });
  await expect(denied).rejects.toThrow(/^Workbench input unavailable$/);
  expect(port.postMessage).toHaveBeenCalledTimes(count + 1);
});

it('never queues a link behind another operation or a live recording between polls', async () => {
  const { answer, click, port, last, reply } = channel();
  answer({ capabilities: links });
  const linked = currentLinkedInput()!;
  const { options } = speech();
  const pending = click(() => linked.revealFile(path));
  await expect(click(() => linked.selectObject(scene, object))).rejects.toThrow();
  expect(() => linked.startDictation(options)).toThrow();
  await expect(linked.pickFolder()).rejects.toThrow();
  reply({ action: 'revealFile', revealed: true });
  await pending;
  const session = linked.startDictation(options);
  const recordingId = last().input.recordingId;
  reply({ recordingId, state: 'listening', text: '', partial: '' });
  await vi.advanceTimersByTimeAsync(0);
  await expect(click(() => linked.selectObject(scene, object))).rejects.toThrow();
  await expect(click(() => linked.revealFile(path))).rejects.toThrow();
  const done = session.stop();
  await vi.advanceTimersByTimeAsync(0);
  expect(last().input).toEqual({ action: 'finish', recordingId });
  reply({ recordingId, state: 'ended', text: 'done', partial: '' });
  await done;
  expect(options.onFinal).toHaveBeenCalledExactlyOnceWith('done');
  expect(port.postMessage).toHaveBeenCalledTimes(3);
});

it.each(['timeout', 'navigation', 'replacement', 'pagehide', 'closed'])(
  'rejects late readback on %s and retires cached link methods', async cause => {
    const { answer, child, click, connect, port, reply } = channel();
    answer({ capabilities: links });
    const old = currentLinkedInput()!;
    const denied = expect(click(() => old.selectObject(scene, object))).rejects.toThrow('Workbench input unavailable');
    if (cause === 'timeout') act(() => { vi.advanceTimersByTime(12_001); });
    if (cause === 'navigation') child.location.port = '42301';
    if (cause === 'replacement') connect();
    if (cause === 'pagehide') act(() => { child.dispatchEvent(new Event('pagehide')); });
    if (cause === 'closed') act(() => { port.dispatchEvent(new Event('close')); });
    act(() => { reply({ action: 'selectObject', selected: object }); });
    await denied;
    expect(currentLinkedInput()).toBeNull();
    await expect(click(() => old.revealFile(path))).rejects.toThrow();
    expect(port.postMessage).toHaveBeenCalledTimes(1);
  },
);

it('never opens native input without an advertised action and focused user activation', async () => {
  const { focus, activation, answer, port } = channel();
  answer({ capabilities: { folder: false, languages: ['en-US'] } });
  const { options } = speech();
  await expect(input!.pickFolder()).rejects.toThrow();
  expect(() => input!.startDictation(options)).toThrow();
  activation.isActive = false;
  expect(() => input!.startDictation({ ...options, language: 'en-US' })).toThrow();
  activation.isActive = true;
  focus.mockReturnValue(false);
  expect(() => input!.startDictation({ ...options, language: 'en-US' })).toThrow();
  expect(port.postMessage).not.toHaveBeenCalled();
});

it('sends no path or environment, accepts only the current selection, and does not retry', async () => {
  const { answer, port, last, send, reply, activation } = channel();
  answer();
  activation.isActive = false;
  await expect(input!.pickFolder()).rejects.toThrow();
  activation.isActive = true;
  const choice = input!.pickFolder();
  expect(last()).toEqual({ id: expect.stringMatching(uuid), input: { action: 'pickFolder' } });
  await expect(input!.pickFolder()).rejects.toThrow();
  const first = last().id;
  send({ id: crypto.randomUUID(), ok: true, value: { directory: 'C:/wrong' } });
  send({ id: first, ok: true, value: { directory: 'C:/untrusted' } }, false);
  reply({ directory: 'D:\\项目\\shot 01' });
  await expect(choice).resolves.toBe('D:\\项目\\shot 01');
  const cancelled = input!.pickFolder();
  expect(last().id).not.toBe(first);
  send({ id: first, ok: true, value: { directory: 'D:/late' } });
  reply({ directory: null });
  await expect(cancelled).resolves.toBeNull();
  const denied = input!.pickFolder();
  send({ id: last().id, ok: false, error: 'private details' });
  await expect(denied).rejects.toThrow(/^Workbench input unavailable$/);
  expect(port.postMessage).toHaveBeenCalledTimes(3);
});

it('rejects network, device, relative, traversal, alternate stream, control and ambiguous paths', async () => {
  const { answer, reply } = channel();
  answer();
  for (const directory of [
    '\\\\server\\share', '\\\\?\\C:\\project', '\\\\.\\pipe\\test', 'C:relative', '/tmp/x', '../x',
    'D:/a/../b', 'D:\\.\\other', 'D:/project:stream', 'D:/bad\nname', 'D:/nul.txt', 'D:/COM1',
    'D:/trailing.', 'D:/a//b', 'D:/a ', 'file:///D:/work', 1, ['D:/work'],
  ]) {
    const picked = input!.pickFolder();
    reply({ directory });
    await expect(picked).rejects.toThrow();
  }
  const extra = input!.pickFolder();
  reply({ directory: 'D:/ok', sessionId: 'wrong' });
  await expect(extra).rejects.toThrow();
});

it('retires pending results and the old capability object on replacement and navigation', async () => {
  const { answer, child, port, connect, parent, hello, reply } = channel();
  answer();
  const old = input!;
  const first = old.pickFolder();
  connect();
  await expect(first).rejects.toThrow();
  expect(port.close).toHaveBeenCalledOnce();
  expect(parent.postMessage.mock.lastCall![0].frameId).not.toBe(hello.frameId);
  await expect(old.pickFolder()).rejects.toThrow();
  answer();
  expect(input).toBeNull();
  answer({ frameId: parent.postMessage.mock.lastCall![0].frameId });
  const next = input!.pickFolder();
  child.location.port = '42123';
  act(() => { reply({ directory: 'D:/retired' }); });
  await expect(next).rejects.toThrow();
  expect(input).toBeNull();
});

it('serializes start, read and one finish, then drains the terminal result exactly once', async () => {
  const { answer, last, reply, port, hello } = channel();
  answer();
  const { options } = speech();
  const session = input!.startDictation(options);
  const recordingId = last().input.recordingId;
  expect(recordingId).toMatch(uuid);
  expect(recordingId).not.toBe(hello.frameId);
  expect(last().input).toEqual({ action: 'start', language: 'zh-CN', recordingId });
  const result = { recordingId, state: 'listening', text: 'hello', partial: 'world' };
  reply(result);
  await vi.advanceTimersByTimeAsync(140);
  expect(options.onPreview).toHaveBeenCalledWith('hello', 'world');
  expect(last().input).toEqual({ action: 'read', recordingId });
  const done = session.stop();
  expect(session.stop()).toBe(done);
  expect(port.postMessage).toHaveBeenCalledTimes(2);
  reply(result);
  await vi.advanceTimersByTimeAsync(0);
  expect(last().input).toEqual({ action: 'finish', recordingId });
  reply({ ...result, state: 'finishing' });
  await vi.advanceTimersByTimeAsync(140);
  expect(last().input).toEqual({ action: 'read', recordingId });
  reply({ ...result, state: 'ended', text: 'done', partial: '' });
  await done;
  expect(options.onFinal).toHaveBeenCalledExactlyOnceWith('done');
  expect(options.onError).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenCalledTimes(4);
});

it.each(['blur', 'hidden', 'abort'])('drops late speech on %s even while start is pending', async cause => {
  const { answer, last, reply, port, child } = channel();
  answer();
  const { options, controller } = speech();
  const session = input!.startDictation(options);
  const recordingId = last().input.recordingId;
  if (cause === 'hidden') {
    Object.assign(document, { visibilityState: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
  } else if (cause === 'blur') child.dispatchEvent(new Event('blur'));
  else controller.abort();
  expect(options.onCancel).toHaveBeenCalledOnce();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
  reply({ recordingId, state: 'listening', text: '', partial: 'late' });
  await vi.advanceTimersByTimeAsync(0);
  expect(last().input).toEqual({ action: 'cancel', recordingId });
  reply({ recordingId, state: 'cancelled', text: '', partial: '' });
  await session.stop();
  expect(options.onPreview).not.toHaveBeenCalled();
  expect(options.onFinal).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});

it('revokes the picker and shared capabilities when the peer closes during a request', async () => {
  const { answer, port } = channel();
  answer();
  const retired = input!;
  const pending = retired.pickFolder();
  act(() => { port.dispatchEvent(new Event('close')); });
  await expect(pending).rejects.toThrow('Workbench input unavailable');
  expect(input).toBeNull();
  await expect(retired.pickFolder()).rejects.toThrow();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
});

it.each(['recording', 'state', 'extra', 'size', 'refused'])('discards an invalid %s reply and cancels exactly once', async cause => {
  const { answer, reply, send, last, port } = channel();
  answer();
  const { options, controller } = speech();
  options.onError.mockImplementation(() => controller.abort());
  const session = input!.startDictation(options);
  const recordingId = last().input.recordingId;
  if (cause === 'refused') send({ id: last().id, ok: false });
  else reply({
    recordingId: cause === 'recording' ? crypto.randomUUID() : recordingId,
    state: cause === 'state' ? 'unknown' : 'ended',
    text: cause === 'size' ? 'x'.repeat(8193) : 'invalid', partial: '',
    ...(cause === 'extra' && { sessionId: 'other' }),
  });
  await vi.advanceTimersByTimeAsync(0);
  expect(last().input).toEqual({ action: 'cancel', recordingId });
  reply({ recordingId, state: 'cancelled', text: '', partial: '' });
  await session.stop();
  expect(options.onError).toHaveBeenCalledExactlyOnceWith('unavailable');
  expect(options.onCancel).not.toHaveBeenCalled();
  expect(options.onFinal).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});

it('rejects a closed or expired picker without replaying or returning a late directory', async () => {
  const { answer, port, reply } = channel();
  answer();
  const result = input!.pickFolder();
  const denied = expect(result).rejects.toThrow('Workbench input unavailable');
  act(() => { vi.advanceTimersByTime(300_001); });
  reply({ directory: 'D:/late' });
  await denied;
  expect(input).toBeNull();
  expect(port.close).toHaveBeenCalledOnce();
  expect(port.postMessage).toHaveBeenCalledTimes(1);
});

it('stops polling and detaches on pagehide while speech is live', async () => {
  const { answer, port, reply, child, last } = channel();
  answer();
  const { options } = speech();
  input!.startDictation(options);
  const recordingId = last().input.recordingId;
  reply({ recordingId, state: 'listening', text: '', partial: 'temporary' });
  await vi.advanceTimersByTimeAsync(0);
  act(() => { child.dispatchEvent(new Event('pagehide')); });
  expect(input).toBeNull();
  expect(last().input).toEqual({ action: 'cancel', recordingId });
  expect(port.close).toHaveBeenCalledOnce();
  expect(port.onmessage).toBeNull();
  await vi.advanceTimersByTimeAsync(10_000);
  expect(options.onCancel).toHaveBeenCalledOnce();
  expect(options.onFinal).not.toHaveBeenCalled();
  expect(port.postMessage).toHaveBeenCalledTimes(2);
});
