import assert from 'node:assert/strict';
import { createRequire, Module } from 'node:module';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { build } from 'esbuild';

test('the shared composer can accept a draft while sending is temporarily disabled', async () => {
  const output = await build({
    stdin: {
      contents: `export { AgentThread } from '@auroraview/agent-ui';`,
      resolveDir: process.cwd(),
      loader: 'js',
    },
    bundle: true, platform: 'node', format: 'cjs', write: false, logLevel: 'silent',
    external: ['react', 'react-dom', 'react/jsx-runtime', '@assistant-ui/react', '@lobehub/streamdown'],
  });
  const filename = `${process.cwd()}/agent-ui-composer-test.cjs`;
  const fixture = new Module(filename);
  fixture.filename = filename;
  fixture.paths = Module._nodeModulePaths(process.cwd());
  fixture.require = createRequire(filename);
  fixture._compile(output.outputFiles[0].text, filename);
  const Thread = fixture.exports.AgentThread;
  const render = (inputEnabled) => renderToStaticMarkup(React.createElement(Thread, {
    messages: [], enabled: false, inputEnabled, onSend: async () => {},
  }));
  const textarea = (markup) => markup.match(/<textarea\b[^>]*>/)?.[0];
  const send = (markup) => markup.match(/<button\b[^>]*aria-label="Send"[^>]*>/)?.[0];

  const waiting = render(true);
  assert.ok(textarea(waiting));
  assert.doesNotMatch(textarea(waiting), /\bdisabled(?:=|\s|>)/);
  assert.match(send(waiting), /\bdisabled=/);

  const unavailable = render(undefined);
  assert.match(textarea(unavailable), /\bdisabled=/);
  assert.match(send(unavailable), /\bdisabled=/);
});
