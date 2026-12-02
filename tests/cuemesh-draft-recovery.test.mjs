import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { create } from 'react-test-renderer';
import {
  AssistantRuntimeProvider, MessageNotSentError, useAui, useExternalStoreRuntime,
} from '@assistant-ui/react';

test('the real composer restores an unsent draft without overwriting newer text', async () => {
  const previousAct = globalThis.IS_REACT_ACT_ENVIRONMENT;
  globalThis.IS_REACT_ACT_ENVIRONMENT = true;
  let composer;
  let rejectSend;
  const send = new Promise((_, reject) => { rejectSend = reject; });

  function Probe() {
    composer = useAui().composer;
    return null;
  }
  function Harness() {
    const runtime = useExternalStoreRuntime({ messages: [], convertMessage: (message) => message, onNew: () => send });
    return React.createElement(AssistantRuntimeProvider, { runtime }, React.createElement(Probe));
  }

  let renderer;
  try {
    await act(async () => { renderer = create(React.createElement(Harness)); });
    await act(async () => { composer.setText('unsent task'); composer.send(); });
    assert.equal(composer.getState().text, '');
    await act(async () => { composer.setText('new draft'); rejectSend(new MessageNotSentError()); await send.catch(() => {}); });
    assert.equal(composer.getState().text, 'unsent task\nnew draft');
  } finally {
    if (renderer) await act(async () => renderer.unmount());
    globalThis.IS_REACT_ACT_ENVIRONMENT = previousAct;
  }
});
