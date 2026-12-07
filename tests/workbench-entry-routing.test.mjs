import assert from 'node:assert/strict';
import test from 'node:test';
import { resolveWorkbenchEntrySurface } from '../src/platform/platformAdapter.ts';

test('defaults Tauri desktop shell to Gateway Center unless Personal Studio is selected', () => {
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: true, savedMode: null }),
    'gateway',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: true, savedMode: 'personal' }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?workbench=gateway',
      pathname: '/',
      isTauri: true,
      savedMode: 'personal',
    }),
    'gateway',
  );
});

test('routes Mobile QR, 4G/5G Cloud Relay, Web HTTP, and DCC AuroraView dock directly to Personal Studio', () => {
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '?mobile=1', pathname: '/', isTauri: false, savedMode: null }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?mobile=1',
      pathname: '/r/workstation-node-01/',
      isTauri: false,
      savedMode: null,
    }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({ search: '', pathname: '/', isTauri: false, savedMode: null }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?dccHost=maya&surface=auroraview',
      pathname: '/',
      isTauri: true,
      savedMode: null,
    }),
    'personal',
  );
  assert.equal(
    resolveWorkbenchEntrySurface({
      search: '?window=pet',
      pathname: '/',
      isTauri: true,
      savedMode: 'personal',
    }),
    'pet',
  );
});
