import ctypes, json, os, pathlib, socket, subprocess, sys, tempfile, time
from ctypes import wintypes
from urllib.request import Request, urlopen
from urllib.error import URLError

if sys.platform != 'win32' or len(sys.argv) != 2:
    raise SystemExit('Usage: python cuemesh-process-cleanup.py <cuemesh.exe> (Windows only)')
executable = pathlib.Path(sys.argv[1]).resolve(strict=True)
kernel = ctypes.WinDLL("kernel32", use_last_error=True)
kernel.OpenProcess.argtypes = [wintypes.DWORD,wintypes.BOOL,wintypes.DWORD]
kernel.OpenProcess.restype = wintypes.HANDLE
kernel.WaitForSingleObject.argtypes = [wintypes.HANDLE,wintypes.DWORD]
kernel.CloseHandle.argtypes = [wintypes.HANDLE]
def process_handles(ids):
    handles = [kernel.OpenProcess(0x100000, False, pid) for pid in ids]
    if not all(handles):
        for handle in handles:
            if handle:
                kernel.CloseHandle(handle)
        raise RuntimeError('Could not open an isolated fixture process for verification')
    return handles
def exited(handles):
    assert all(kernel.WaitForSingleObject(h, 4000) == 0 for h in handles)
def until(fn, seconds=12):
    end=time.monotonic()+seconds
    while time.monotonic()<end:
        try:
            if result:=fn():return result
        except (URLError,FileNotFoundError,json.JSONDecodeError):pass
        time.sleep(.1)
    raise AssertionError("timeout")
agent = r"""
import json,os,pathlib,subprocess,sys,time
import traceback
trace=pathlib.Path(__file__).with_name("agent-error.txt")
sys.excepthook=lambda *args:trace.write_text("".join(traceback.format_exception(*args)))
tag=sys.argv[1]
child=subprocess.Popen([sys.executable,'-c','import time;time.sleep(180)'])
pathlib.Path(tag+'.json').write_text(json.dumps([os.getpid(),child.pid]))
if tag=='hold':
    time.sleep(180)
if tag=='claude':
    for line in sys.stdin:time.sleep(180)
else:
    for line in sys.stdin:
        r=json.loads(line)
        if 'id' not in r:continue
        if r['method']=='initialize':result={'protocolVersion':1}
        elif r['method']=='session/new':result={'sessionId':'fixture-acp-session'}
        elif r['method']=='session/prompt':result={'stopReason':'end_turn'}
        else:raise ValueError(r['method'])
        print(json.dumps({'jsonrpc':'2.0','id':r['id'],'result':result}),flush=True)
"""
signal_sender = r"""
import ctypes,sys,time
k=ctypes.WinDLL('kernel32',use_last_error=True)
k.FreeConsole()
assert k.AttachConsole(int(sys.argv[1])),ctypes.get_last_error()
handler=ctypes.WINFUNCTYPE(ctypes.c_int,ctypes.c_uint)(lambda event:1)
assert k.SetConsoleCtrlHandler(handler,1),ctypes.get_last_error()
assert k.GenerateConsoleCtrlEvent(1,0),ctypes.get_last_error()
time.sleep(.3)
"""
with tempfile.TemporaryDirectory(ignore_cleanup_errors=True) as folder:
    root=pathlib.Path(folder)
    (root/'agent.py').write_text(agent)
    (root/'send-private-console-break.py').write_text(signal_sender)
    buddy=root/'buddy.cmd'
    buddy.write_text(f'@"{sys.executable}" "{root / "agent.py"}" buddy\n')
    with socket.socket() as sock:
        sock.bind(('127.0.0.1',0))
        port=sock.getsockname()[1]
    server=None
    sentinel=subprocess.Popen([sys.executable,'-c','import time;time.sleep(180)'],creationflags=subprocess.CREATE_NO_WINDOW)
    stored=[]
    def launch(hidden=False):
        global server
        manifest='''apiVersion: cuemesh.dev/v1
kind: Team
metadata: {name: cleanup-fixture, manifest: cleanup-fixture}
agents:
'''
        for name, command, protocol in [
            ('buddy',[str(buddy)],''),
            ('codex',[sys.executable,str(root/'agent.py'),'hold'],', protocol: codex-app-server'),
            ('claude',[sys.executable,str(root/'agent.py'),'claude'],', protocol: claude-cli'),
        ]:
            typ='workbuddy' if name=='buddy' else 'generic'
            manifest+=f'''  - id: {name}
    type: {typ}
    capabilities: {{sessions: supported, acp: supported}}
    entrypoints:
      acp: {{command: {json.dumps(command)}, cwd: "env:CUEMESH_WORKSPACE"{protocol}}}
'''
        (root/'cleanup.cuemesh.yaml').write_text(manifest)
        env={k:v for k,v in os.environ.items() if not k.startswith('CUEMESH_')}
        env.update(CUEMESH_HOME=folder,CUEMESH_WORKSPACE=folder)
        startup=subprocess.STARTUPINFO(dwFlags=subprocess.STARTF_USESHOWWINDOW,wShowWindow=subprocess.SW_HIDE)
        server=subprocess.Popen([str(executable),'serve','--bind',f'127.0.0.1:{port}','--dir',folder,'--database',str(root/'db.sqlite')],env=env,cwd=folder,creationflags=(subprocess.CREATE_NO_WINDOW if hidden else subprocess.CREATE_NEW_CONSOLE),startupinfo=startup)
        until(lambda:api('/runtime'))
    def api(path,payload=None):
        req=Request(f'http://127.0.0.1:{port}/api/v1'+path, None if payload is None else json.dumps(payload).encode(),{'Content-Type':'application/json'})
        with urlopen(req,timeout=4) as r:return json.load(r)
    def run(tag):
        session=api('/sessions',{'agent_id':tag})['id']
        return api(f'/sessions/{session}/runs',{'content':'isolated lifecycle test'})['id']
    def handles(tag):
        result=process_handles(until(lambda:json.loads((root/(tag+'.json')).read_text())))
        stored.extend(result)
        return result
    def collect(values):
        # Windows process handles prove the exact process objects exited, even if a PID is reused.
        try:
            exited(values)
        finally:
            for value in values:
                kernel.CloseHandle(value)
                stored.remove(value)
    def done(run,status):
        return api('/runs/'+run)['status']==status
    try:
        launch()
        active=run('codex')
        try:pending_handles=handles('hold')
        except AssertionError:raise AssertionError(api('/runs/'+active), (root/'agent-error.txt').read_text() if (root/'agent-error.txt').exists() else 'no agent exception')
        api('/runs/'+active+'/cancel',{})
        until(lambda:done(active,'cancelled'))
        collect(pending_handles)
        print('PASS cancellation during Codex initialize killed the isolated process tree',flush=True)
        buddy_run=run('buddy')
        buddy_handles=handles('buddy')
        until(lambda:done(buddy_run,'completed'))
        claude_run=run('claude')
        claude_handles=handles('claude')
        subprocess.run([sys.executable,str(root/'send-private-console-break.py'),str(server.pid)],creationflags=subprocess.CREATE_NO_WINDOW,check=True,timeout=8)
        assert server.wait(timeout=8)==0
        collect(buddy_handles+claude_handles)
        assert sentinel.poll() is None
        print('PASS CTRL_BREAK shutdown killed resident ACP shim and active Claude trees',flush=True)
        (root/'hold.json').unlink()
        launch()
        active=run('codex')
        try:pending_handles=handles('hold')
        except AssertionError:raise AssertionError(api('/runs/'+active), (root/'agent-error.txt').read_text() if (root/'agent-error.txt').exists() else 'no agent exception')
        server.kill();server.wait(timeout=8)
        collect(pending_handles)
        assert sentinel.poll() is None
        launch(hidden=True)
        print('PASS forced parent termination killed the Agent tree and same-port restart succeeded; unrelated process retained',flush=True)
    finally:
        if server is not None and server.poll() is None:server.kill();server.wait(timeout=8)
        sentinel.terminate();sentinel.wait(timeout=8)
        for handle in stored:kernel.CloseHandle(handle)
