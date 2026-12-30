import { describe, expect, it, vi, afterEach } from 'vitest';
import { currentLinkedDcc, linkedDcc, panelInstances, queryLinkedInstances, readLinkedInstances } from './linkedDcc';
import { captureDccRun, liveDccInstances, resolveDccRun } from '../lib/dccRunTarget';
import { resolveCueMeshOrigin, resolveLocalStudioBridgeOrigin } from './platformAdapter';
import { resolveAgentHostSurface } from '@auroraview/agent-ui';

const id='4a56003c-529b-4c04-94e0-9e86f33949af';
const origin='http://127.0.0.1:49284';
const search='?workbench=personal&surface=auroraview&dcc=maya&instanceId='+id+'&dccPid=4172';
const target={app:'maya',id,pid:4172,origin};
const row={app:'maya',id,host_pid:4172,instance_type:'gui',version:'2024',label:'Maya 2024',access_mode:'allow'};
const different={...row,id:'2515e0df-a7c0-458f-9051-841dde25ba6a',host_pid:5321};
const draft={activeBoundDccId:null,pendingDccRefs:[],pendingDccBindings:{},instances:[]};

afterEach(()=>vi.unstubAllGlobals());
describe('linked DCC workbench',()=>{
  it.each(['maya', 'houdini', '3dsmax', 'blender', 'unreal'])('captures the same exact identity in %s', app => {
    const location = { origin, search: search.replace('maya', app) };
    vi.stubGlobal('window', { location });
    const host = resolveAgentHostSurface(location.search);
    const panel = linkedDcc();
    expect(panel).toEqual({ ...target, app });
    const intent = captureDccRun(draft, host.dccApp!);
    const live = liveDccInstances(panelInstances({ instances: [{ ...row, app }] }, panel!));
    expect(resolveDccRun(intent, live)).toMatchObject({ kind: 'online', pid: target.pid, binding: { id, app } });
  });

  it('uses the ordinary Agent UI host contract with an exact instance and process',()=>{
    expect(linkedDcc({search,origin})).toEqual(target);
    expect(resolveAgentHostSurface(search)).toMatchObject({isEmbeddedDcc:true,dccApp:'maya',instanceId:id});
    expect(linkedDcc({search:'?surface=mobile',origin})).toBeUndefined();
    expect(linkedDcc({search:'?surface=auroraview&dcc=maya',origin})).toBeUndefined();
  });
  it('does not accept stale profiles, remote origins, duplicate or corrupt hints',()=>{
    for (const bad of [search+'&dccPid=1',search+'&cuemesh=https://other.test',
      search.replace('4172','0'),search.replace(id,id.slice(0,8)),search.replace('maya',''),
      search.replace('personal','gateway'),search.replace('auroraview','web')]) {
      expect(linkedDcc({search:bad,origin})).toBeNull();
    }
    for (const bad of ['https://example.test','http://localhost:19','http://127.0.0.1:90901']) {
      expect(linkedDcc({search,origin:bad})).toBeNull();
    }
  });
  it('does not let saved web or development gateways redirect a linked host',()=>{
    vi.stubGlobal('window',{location:{origin,search},localStorage:{getItem:()=> 'https://other.test'}});
    expect(resolveCueMeshOrigin()).toBe(origin);
    expect(resolveLocalStudioBridgeOrigin()).toBe(origin);
  });
  it('does not turn a linked frame into an ordinary client or a second editor via navigation', () => {
    const location = new URL(origin + '/' + search);
    vi.stubGlobal('window', { location });
    const panel = linkedDcc();
    expect(currentLinkedDcc(panel, origin)).toBe(true);
    expect(currentLinkedDcc(panel, 'http://127.0.0.1:6553')).toBe(false);
    for (const change of ['', search.replace(id, different.id), search.replace('4172', '5321')]) {
      location.search = change;
      expect(linkedDcc()).toBeNull();
      expect(currentLinkedDcc(panel, origin)).toBe(false);
      expect(resolveDccRun({ refs: [] }, [])).toEqual({ kind: 'unavailable' });
    }
  });
  it('rejects ambiguous labels, sidecar-only PIDs, revoked rows and non-GUI targets', () => {
    vi.stubGlobal('window', { location: { origin, search } });
    const intent = captureDccRun(draft, 'maya');
    const [instance] = liveDccInstances(panelInstances({ instances: [row] }, target));
    expect(captureDccRun({ ...draft, pendingDccRefs: ['maya-obsolete'] }, 'maya').target?.kind).toBe('unavailable');
    expect(captureDccRun({ ...draft, pendingDccRefs: ['dcc-target:maya'] }, 'maya').target).toEqual({
      kind: 'instance', binding: { id, app: target.app, pid: target.pid },
    });
    expect(panelInstances({ instances: [{ ...row, revoked: true }] }, target)).toEqual([]);
    expect(resolveDccRun(intent, [{ ...instance, hostPid: undefined, pid: target.pid }]).kind).toBe('unavailable');
    expect(resolveDccRun(intent, [{ ...instance, instanceType: 'worker' }]).kind).toBe('unavailable');
  });
  it('two Maya processes remain unambiguous, while duplicate identities fail closed',()=>{
    vi.stubGlobal('window',{location:{origin,search}});
    const matched=liveDccInstances(panelInstances({instances:[different,row]},target));
    const intent=captureDccRun({...draft,activeBoundDccId:different.id},'maya');
    expect(resolveDccRun(intent, matched)).toMatchObject({kind:'online',pid:4172,binding:{id}});
    for(const invalid of [[different],[row,row],[{...row,host_pid:5321}],
      [{...row,access_mode:'disabled'}],[{...row,instance_type:'worker'}],[{...row,app:'houdini'}]]) {
      expect(resolveDccRun(intent,liveDccInstances(panelInstances({instances:invalid},target)))).toEqual({kind:'unavailable'});
    }
    expect(captureDccRun({...draft,pendingDccRefs:[different.id]},'maya').target?.kind).toBe('unavailable');
  });
  it('distinguishes a confirmed absence from transport and response errors', async () => {
    expect(await queryLinkedInstances(target, async () => Response.json({ instances: [different] }))).toEqual([]);
    const failures: Record<string, () => Promise<Response>> = {
      'HTTP 503': async () => new Response(null, { status: 503 }),
      'missing inventory': async () => Response.json({}),
      'malformed row': async () => Response.json({ instances: [null] }),
      'invalid JSON': async () => new Response('invalid', { headers: { 'Content-Type': 'application/json' } }),
      'unexpected MIME': async () => new Response('<html>', { headers: { 'Content-Type': 'text/html' } }),
      'transport error': async () => { throw new TypeError('offline'); },
    };
    for (const [reason, reply] of Object.entries(failures)) {
      const request = vi.fn(reply);
      expect(await queryLinkedInstances(target, request), reason).toBeNull();
      expect(request, reason).toHaveBeenCalledOnce();
    }
  });

  it('rejects a late body even if the transport ignored the timeout', async () => {
    vi.useFakeTimers();
    try {
      const request = vi.fn(async () => {
        await vi.advanceTimersByTimeAsync(4501);
        return Response.json({ instances: [row] });
      });
      expect(await queryLinkedInstances(target, request)).toBeNull();
      expect(request).toHaveBeenCalledOnce();
    } finally {
      vi.useRealTimers();
    }
  });

  it('uses only the actual same-origin live inventory and never a fallback port',async()=>{
    const request=vi.fn().mockResolvedValue(Response.json({instances:[row]}));
    expect(await readLinkedInstances(target,request)).toHaveLength(1);
    expect(request).toHaveBeenCalledWith(origin+'/api/v1/dcc/instances',expect.objectContaining({
      cache:'no-store',mode:'same-origin',redirect:'error',credentials:'same-origin',
    }));
    request.mockResolvedValue(new Response('<html>fallback</html>',{headers:{'Content-Type':'text/html'}}));
    expect(await readLinkedInstances(target,request)).toEqual([]);
    expect(request).toHaveBeenCalledTimes(2);
  });
});
