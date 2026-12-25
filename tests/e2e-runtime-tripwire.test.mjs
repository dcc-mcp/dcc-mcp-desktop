import assert from 'node:assert/strict';
import test from 'node:test';
import {
  consoleTextFromCdp,
  createRuntimeTripwire,
  exceptionTextFromCdp,
} from '../scripts/lib/e2e-runtime-tripwire.mjs';

const errorEvent = (...args) => ({
  method: 'Runtime.consoleAPICalled',
  params: { type: 'error', args },
});

test('extracts readable text from exception and console payloads', () => {
  assert.equal(
    exceptionTextFromCdp({
      exceptionDetails: { exception: { description: 'TypeError: boom' } },
    }),
    'TypeError: boom',
  );
  assert.equal(
    exceptionTextFromCdp({ exceptionDetails: { text: 'Uncaught ReferenceError: nope' } }),
    'Uncaught ReferenceError: nope',
  );
  assert.equal(consoleTextFromCdp({ args: [{ value: 'invoke' }, { description: 'failed' }] }), 'invoke failed');
  assert.equal(consoleTextFromCdp({ args: [{ value: null }, { value: 0 }] }), 'null 0');
});

test('captures uncaught exceptions and console errors, but ignores browser extensions', () => {
  const tripwire = createRuntimeTripwire();
  tripwire.observe({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { exception: { description: 'TypeError: broken render' } } },
  });
  tripwire.observe({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { exception: { description: 'chrome-extension://abc/content.js failed' } } },
  });
  tripwire.observe({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { url: 'chrome-extension://abc/content.js', text: 'Uncaught' } },
  });
  tripwire.observe({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { url: 'moz-extension://abc/content.js', text: 'Uncaught' } },
  });
  tripwire.observe({
    method: 'Runtime.exceptionThrown',
    params: { exceptionDetails: { url: 'http://127.0.0.1:1420/app.js', text: 'Uncaught app failure' } },
  });
  tripwire.observe(errorEvent({ value: 'invoke failed: gateway offline' }));
  tripwire.observe({ method: 'Runtime.consoleAPICalled', params: { type: 'log', args: [{ value: 'ok' }] } });

  assert.deepEqual(tripwire.pageErrors, ['TypeError: broken render', 'Uncaught app failure']);
  assert.deepEqual(tripwire.consoleErrors, ['invoke failed: gateway offline']);
});

test('ignores only explicitly allowed console error patterns', () => {
  const tripwire = createRuntimeTripwire({
    ignoreConsoleErrors: [/Failed to load resource: net::ERR_CONNECTION_REFUSED/],
  });
  tripwire.observe(errorEvent({ value: 'Failed to load resource: net::ERR_CONNECTION_REFUSED' }));
  tripwire.observe(errorEvent({ value: 'Failed to load resource: the server responded with a status of 500' }));

  assert.deepEqual(tripwire.consoleErrors, [
    'Failed to load resource: the server responded with a status of 500',
  ]);
});

test('only warnings matching fatal warning patterns fail a scenario', () => {
  const tripwire = createRuntimeTripwire({
    fatalWarningPatterns: [/plugin failed to activate/i],
  });
  tripwire.observe({
    method: 'Runtime.consoleAPICalled',
    params: { type: 'warning', args: [{ value: 'ordinary browser advisory' }] },
  });
  tripwire.observe({
    method: 'Runtime.consoleAPICalled',
    params: { type: 'warning', args: [{ value: 'Plugin failed to activate: bridge-registry' }] },
  });

  assert.deepEqual(tripwire.consoleWarnings, ['Plugin failed to activate: bridge-registry']);
});

test('marks attribute new runtime issues to the scenario that caused them', () => {
  const tripwire = createRuntimeTripwire();
  tripwire.observe(errorEvent({ value: 'pre-existing loader warning' }));

  const mark = tripwire.mark();
  tripwire.observe(errorEvent({ value: 'new failure while opening dialog' }));
  const issues = tripwire.issuesSince(mark);

  assert.deepEqual(issues.pageErrors, []);
  assert.deepEqual(issues.consoleErrors, ['new failure while opening dialog']);
  assert.throws(
    () => tripwire.assertClean(mark, 'Open settings dialog'),
    /Open settings dialog: runtime tripwire found 1 unexpected issue\(s\): .*new failure while opening dialog/,
  );
});

test('a clean scenario leaves the tripwire assertion silent', () => {
  const tripwire = createRuntimeTripwire();
  const mark = tripwire.mark();
  tripwire.observe({
    method: 'Runtime.consoleAPICalled',
    params: { type: 'info', args: [{ value: 'informational log' }] },
  });

  assert.doesNotThrow(() => tripwire.assertClean(mark, 'No-op scenario'));
  assert.deepEqual(tripwire.issuesSince(mark), {
    pageErrors: [],
    consoleErrors: [],
    consoleWarnings: [],
  });
});
