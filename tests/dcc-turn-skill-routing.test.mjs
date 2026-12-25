import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { build } from 'esbuild';

const entry = fileURLToPath(new URL('../src/windows/main/cuemesh/dccTurnSkills.ts', import.meta.url));
const compiled = await build({
  entryPoints: [entry], write: false, platform: 'node', format: 'esm', bundle: true,
  plugins: [{
    name: 'dcc-transport-test',
    setup(builder) {
      builder.onResolve({filter: /^\.\/client$/}, () => ({path: 'client', namespace: 'test'}));
      builder.onLoad({filter: /.*/, namespace: 'test'}, () => ({
        contents: 'export const mapDccInventory = data => data.instances; export const read = (client, op) => client.read(op);',
      }));
    },
  }],
});
const api = await import('data:text/javascript;base64,' + Buffer.from(compiled.outputFiles[0].contents).toString('base64'));
const a = {app: 'blender', label: 'Studio', id: '90127a48-9620-4c28-902d-24b3fd489035', host_pid: 88, gateway_id: 'desk'};
const b = {...a, id: '1dbc62ad-e7ab-4508-ad95-b95bed87f484', host_pid: 99};
const name = 'blender-camera';
const choice = {target:a, name};

function client(fault = '') {
  const calls = [];
  let activated = fault === 'loaded';
  return { calls, async read(op) {
    calls.push(op);
    if (op.kind === 'dcc_instances') {
      const changed = fault === 'changed' && calls.length > 1;
      return {instances: [b, changed ? {...a, host_pid:101} : a]};
    }
    assert.equal(op.instance_id, a.id);
    if (op.kind === 'dcc_skills') {
      const loaded = activated && fault !== 'no-readback';
      return {instance_id:a.id, skills: [{name, status: loaded ? 'loaded' : 'discovered',
        loaded, available: fault !== 'missing'}]};
    }
    assert.equal(op.kind, 'load_dcc_skill');
    assert.equal(op.name, name);
    if (fault === 'offline') throw new Error('offline');
    activated = true;
    return {instance_id: fault === 'other-target' ? b.id : a.id, name, loaded:true};
  }};
}

test('ordinary text preserves automatic selection and references cannot switch hosts', () => {
  assert.equal(api.resolveDccChoice('Talk about blender-camera', undefined, [a,b]), undefined);
  assert.equal(api.resolveDccChoice('Title costs $10', undefined, [a]), undefined);
  assert.equal(api.resolveDccChoice('Use blender-camera now', undefined, [a,b], a.id).target, a);
  assert.equal(api.resolveDccChoice('Use blender-camera. List the cameras.', undefined, [a,b], a.id).name, name);
  assert.equal(api.namedDccSkill('Use blender-camera.v2. List'), 'blender-camera.v2');
  assert.equal(api.namedDccSkill('Use blender-camera.. List'), 'blender-camera.');
  assert.equal(api.resolveDccChoice('使用技能 blender-camera，读取焦距', undefined, [a]).name, name);
  assert.throws(() => api.resolveDccChoice('$dcc:blender-camera inspect', undefined, [a,b]), /多个/);
  assert.throws(() => api.resolveDccChoice('$dcc:maya-camera inspect', choice, [a,b], a.id), /不一致/);
  assert.throws(() => api.resolveDccChoice('inspect', choice, [a,b], b.id), /更改/);
  assert.throws(() => api.resolveDccChoice('inspect', choice, [{...a, gateway_id:'new'}], a.id), /更改/);
  assert.throws(() => api.resolveDccChoice('inspect', choice, [{...a, host_pid:100}], a.id), /更改/);
});

test('short, duplicated and unbound identities cannot be selected', () => {
  assert.deepEqual(api.liveSkillTargets([a,a,b,{...b,id:'short'}, {...b,id:a.id,host_pid:null}]), [b]);
  assert.deepEqual(api.liveSkillTargets([{...a,host_pid:0}]), []);
  assert.throws(() => api.normalizeCatalog({instance_id:b.id,skills:[]}, a));
  assert.throws(() => api.normalizeCatalog({instance_id:a.id,skills:[{name},{name}]}, a));
  const [legacy] = api.normalizeCatalog({instance_id:a.id,skills:[{name,loaded:true}]}, a);
  assert.equal(legacy.available, false);
  const [mixedCase] = api.normalizeCatalog({
    instance_id:a.id, skills:[{name:'Blender-CameraCheck',status:'loaded',loaded:true,available:true}],
  }, a);
  assert.equal(mixedCase.name, 'Blender-CameraCheck');
  assert.equal(mixedCase.available, true);
});

test('opening a catalog is read-only and selecting an unloaded skill loads exactly once', async () => {
  const c = client();
  assert.equal((await api.listDccSkills(c,a))[0].status,'discovered');
  assert.deepEqual(c.calls.map(op => op.kind), ['dcc_skills']);
  await api.confirmDccSkill(c,choice,() => {});
  await api.confirmDccSkill(c,choice,() => {});
  assert.equal(c.calls.filter(op => op.kind === 'load_dcc_skill').length, 1);
  assert.equal(c.calls.some(op => op.kind === 'create_run'), false);
});

test('failure, stale selection and unconfirmed load never trigger a fallback or retry', async () => {
  for (const fault of ['changed','missing','offline','other-target','no-readback']) {
    const c = client(fault);
    await assert.rejects(api.confirmDccSkill(c,choice,() => {}), undefined, fault);
    const loads = c.calls.filter(op => op.kind === 'load_dcc_skill');
    assert.equal(loads.length, ['changed','missing'].includes(fault) ? 0 : 1, fault);
    assert.ok(loads.every(op => op.instance_id === a.id && op.name === name));
  }
  const stale = client();
  await assert.rejects(api.confirmDccSkill(stale,choice,() => { throw new Error('session changed'); }));
  assert.equal(stale.calls.length,0);
});
