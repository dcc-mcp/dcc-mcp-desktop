import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import test from 'node:test';

const INSTANCE_ID = '142aeb98-1111-4111-8111-111111111111';
const OTHER_ID = '142aeb98-2222-4222-8222-222222222222';
const SHORT = '142aeb98';
const PID = 123;
const APP = 'maya';
const INSPECT = 'dcc_diagnostics__get_instance_info';
const SCENE_INFO = 'maya_scene__get_session_info';
const SCENE_OBJECTS = 'maya_scene__list_objects';

/**
 * Loopback stand-in for the two gateway configurations reported in #257:
 * a legacy gateway answering the diagnostics slug with 404 unknown-slug, and
 * a gateway that publishes the slug without a host-side handler for it.
 */
async function startGateway({ publishDiagnostics }) {
  const calls = [];
  let replaced = false;
  const state = {
    stale: false,
    ambiguous: false,
    wrongReceipt: false,
    replaceOnCall: false,
    turn: 'greeting',
  };
  const server = createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const send = (status, body) => {
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(body));
      };
      const instance = (id, pid) => ({
        instance_id: id,
        instance_short: SHORT,
        dcc_type: APP,
        host: '127.0.0.1',
        host_pid: pid,
        status: 'available',
        stale: false,
        launch_id: replaced ? 'replacement' : 'original',
      });
      if (req.method === 'GET' && req.url === '/v1/instances') {
        const rows = [instance(OTHER_ID, 456), instance(INSTANCE_ID, PID)];
        if (state.stale) rows[1].stale = true;
        if (state.ambiguous) rows.push(instance(INSTANCE_ID, PID));
        send(200, { instances: rows });
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/load_skill') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        assert.equal(body.instance_id, INSTANCE_ID);
        assert.equal(body.skill_name, 'maya-scene');
        send(200, { instance_id: INSTANCE_ID, loaded: true });
        return;
      }
      if (req.method === 'POST' && req.url === '/v1/call') {
        const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
        calls.push(body.tool_slug);
        const prefix = `${APP}.${INSTANCE_ID}.`;
        if (body.tool_slug === `${prefix}${INSPECT}`) {
          if (!publishDiagnostics) {
            send(404, { error: 'unknown-slug', code: 'unknown-slug' });
          } else {
            send(200, { error: 'no-source-file', code: 'no-source-file' });
          }
          return;
        }
        if (body.tool_slug !== `${prefix}${SCENE_INFO}`
          && body.tool_slug !== `${prefix}${SCENE_OBJECTS}`) {
          send(400, { error: 'unknown-action', code: 'unknown-action' });
          return;
        }
        if (state.wrongReceipt) {
          send(200, { _meta: { dcc: { instance_id: OTHER_ID, dcc_type: APP, host_pid: PID } } });
          return;
        }
        if (state.replaceOnCall) replaced = true;
        send(200, {
          _meta: { dcc: { instance_id: INSTANCE_ID, dcc_type: APP, host_pid: PID } },
          request_id: `${state.turn}-read`,
          structuredContent: {
            success: true,
            context: { scene_file: 'D:/private/Scene.ma', object_count: 3 },
          },
        });
        return;
      }
      send(404, { error: 'not-found', code: 'not-found' });
    });
  });
  await new Promise((done) => server.listen(0, '127.0.0.1', done));
  return {
    base: `http://127.0.0.1:${server.address().port}`,
    calls,
    state,
    reset(turn = 'greeting') {
      Object.assign(state, {
        stale: false, ambiguous: false, wrongReceipt: false, replaceOnCall: false, turn,
      });
      replaced = false;
      calls.length = 0;
    },
    close: () => new Promise((done) => server.close(done)),
  };
}

/**
 * Model the diagnostics fallback contract against both mock gateway modes:
 * probe the exact diagnostics slug first, fall back to the verified scene read
 * on 404 unknown-slug or 200 no-source-file, and enforce target binding,
 * launch_id stability, receipt verification, and hang-up revocation.
 */
function createScopedCaller(gateway, target) {
  let revoked = false;
  const call = async (slug) => {
    if (revoked) return { status: 401, body: { error: 'unauthorized' } };
    const prefix = `${target.app}.${SHORT}.`;
    const inspectSlug = `${target.app}.${target.instanceId}.${INSPECT}`;
    const sceneSlug = `${target.app}.${target.instanceId}.${SCENE_INFO}`;
    const objectsSlug = `${target.app}.${target.instanceId}.${SCENE_OBJECTS}`;
    if (slug !== `${prefix}${INSPECT}` && slug !== `${prefix}${SCENE_OBJECTS}`) {
      return { status: 400, body: { error: 'invalid_request' } };
    }
    let reject = await recheck(gateway, target, 'before-load');
    if (reject) return reject;
    const loaded = await fetch(`${gateway.base}/v1/load_skill`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        instance_id: target.instanceId, dcc_type: target.app, skill_name: 'maya-scene',
      }),
    });
    if (!loaded.ok) return { status: 503, body: { error: 'gateway_unavailable' } };
    reject = await recheck(gateway, target, 'after-load');
    if (reject) return reject;
    const postCall = async (toolSlug) => {
      const response = await fetch(`${gateway.base}/v1/call`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ tool_slug: toolSlug, arguments: {}, response_format: 'json' }),
      });
      const body = await response.json();
      return { status: response.status, body };
    };
    const dispatchVerified = async (toolSlug) => {
      const result = await postCall(toolSlug);
      const receipt = result.body?._meta?.dcc;
      if (result.status === 200 && (
        receipt?.instance_id !== target.instanceId
        || receipt?.dcc_type !== target.app
        || receipt?.host_pid !== target.pid
      )) {
        return { status: 503, body: { error: 'gateway_unavailable' } };
      }
      return result;
    };
    let probe = null;
    if (slug === `${prefix}${INSPECT}`) {
      probe = await postCall(inspectSlug);
      const fallbackAllowed = (probe.status === 404 && probe.body?.code === 'unknown-slug')
        || (probe.status === 200 && probe.body?.code === 'no-source-file');
      if (!fallbackAllowed) return { ...probe, probe };
    }
    const response = await dispatchVerified(sceneSlug);
    if (response.status !== 200) return { ...response, probe };
    reject = await recheck(gateway, target, 'after-call');
    if (reject) return { ...reject, probe };
    if (slug === `${prefix}${SCENE_OBJECTS}`) {
      const objects = await dispatchVerified(objectsSlug);
      if (objects.status !== 200) return objects;
      reject = await recheck(gateway, target, 'after-call');
      if (reject) return reject;
      return objects;
    }
    return { ...response, probe };
  };
  return {
    call,
    hangup() {
      revoked = true;
    },
  };
}

async function recheck(gateway, target, stage) {
  const instances = await (await fetch(`${gateway.base}/v1/instances`)).json();
  const matches = instances.instances.filter(
    (row) => row.instance_id === target.instanceId
      && row.dcc_type === target.app
      && row.host_pid === target.pid,
  );
  if (matches.length !== 1
    || matches[0].stale !== false
    || matches[0].launch_id !== target.launchId) {
    return { status: 409, body: { error: 'instance_unavailable', stage } };
  }
  return null;
}

test('Maya-bound greeting, scene query, hang-up, and target rejections work on both gateway configurations', async () => {
  const target = {
    app: APP, instanceId: INSTANCE_ID, pid: PID, launchId: 'original',
  };
  for (const publishDiagnostics of [false, true]) {
    const gateway = await startGateway({ publishDiagnostics });
    try {
      const session = createScopedCaller(gateway, target);
      for (const turn of ['greeting', 'scene-query']) {
        gateway.reset(turn);
        const slug = turn === 'greeting'
          ? `${APP}.${SHORT}.${INSPECT}`
          : `${APP}.${SHORT}.${SCENE_OBJECTS}`;
        const { status, body, probe } = await session.call(slug);
        assert.equal(status, 200, `${publishDiagnostics}/${turn}`);
        assert.equal(body._meta.dcc.instance_id, INSTANCE_ID);
        assert.equal(body._meta.dcc.host_pid, PID);
        assert.equal(body.request_id, `${turn}-read`);
        assert.equal(body.structuredContent.context.object_count, 3);
        if (turn === 'greeting') {
          assert.equal(probe.status, publishDiagnostics ? 200 : 404);
          assert.equal(
            probe.body.code,
            publishDiagnostics ? 'no-source-file' : 'unknown-slug',
          );
          assert.deepEqual(gateway.calls, [
            `${APP}.${INSTANCE_ID}.${INSPECT}`,
            `${APP}.${INSTANCE_ID}.${SCENE_INFO}`,
          ]);
        } else {
          assert.deepEqual(gateway.calls, [
            `${APP}.${INSTANCE_ID}.${SCENE_INFO}`,
            `${APP}.${INSTANCE_ID}.${SCENE_OBJECTS}`,
          ]);
        }
      }

      // Hang-up revokes the scoped caller so subsequent calls are rejected without new dispatches.
      const callsBeforeHangup = gateway.calls.length;
      assert.ok(callsBeforeHangup > 0);
      session.hangup();
      const afterHangup = await session.call(`${APP}.${SHORT}.${INSPECT}`);
      assert.equal(afterHangup.status, 401);
      assert.equal(gateway.calls.length, callsBeforeHangup);

      // Reject stale, ambiguous, mismatched receipt and replaced launch targets.
      const freshSession = createScopedCaller(gateway, target);
      for (const flag of ['stale', 'ambiguous', 'wrongReceipt', 'replaceOnCall']) {
        gateway.reset(flag);
        gateway.state[flag] = true;
        const { status, body } = await freshSession.call(`${APP}.${SHORT}.${INSPECT}`);
        if (flag === 'wrongReceipt') {
          assert.equal(status, 503, flag);
          assert.equal(body.error, 'gateway_unavailable', flag);
        } else {
          assert.equal(status, 409, flag);
          assert.equal(body.error, 'instance_unavailable', flag);
          assert.equal(
            body.stage,
            flag === 'replaceOnCall' ? 'after-call' : 'before-load',
            flag,
          );
        }
      }
    } finally {
      await gateway.close();
    }
  }
});
