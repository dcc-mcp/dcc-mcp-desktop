param(
    [string]$DesktopExecutable = '',
    [string]$PodmanImage = 'docker.io/library/python:3.12-trixie'
)

$ErrorActionPreference = 'Stop'
$repoRoot = (Resolve-Path (Join-Path $PSScriptRoot '../..')).Path
$target = 'x86_64-pc-windows-msvc'
if (-not (Get-Command cargo -ErrorAction SilentlyContinue)) {
    $vxRust = Get-ChildItem "$env:USERPROFILE\.vx\store\rust\*\cargo\bin\cargo.exe" -ErrorAction SilentlyContinue |
        Sort-Object FullName -Descending |
        Select-Object -First 1
    if ($vxRust) {
        $env:PATH = "$($vxRust.Directory.FullName);$env:USERPROFILE\.local\bin;$env:PATH"
    }
}

function Get-FreeLoopbackPort {
    $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
    try {
        $listener.Start()
        return [int]$listener.LocalEndpoint.Port
    } finally {
        $listener.Stop()
    }
}

function Stop-ProcessTreeSafe {
    param([Diagnostics.Process]$Process)
    if ($null -eq $Process) { return }
    try {
        $Process.Refresh()
        if ($Process.HasExited) { return }
    } catch { return }
    $children = @(Get-CimInstance Win32_Process -Filter "ParentProcessId = $($Process.Id)" -ErrorAction SilentlyContinue)
    foreach ($c in $children) {
        Stop-Process -Id ([int]$c.ProcessId) -Force -ErrorAction SilentlyContinue
    }
    try { $Process.Kill() } catch {}
    try { $Process.WaitForExit(5000) | Out-Null } catch {}
}

$runId = [Guid]::NewGuid().ToString('N').Substring(0, 12)
$qaIdentifier = "dev.dcc-mcp.desktop.podman$runId"
$root = Join-Path $env:TEMP "dcc-podman-fed-$runId"
$bundleDir = Join-Path $root 'packaged-app'
$registryDir = Join-Path $root 'registry'
$webviewDir = Join-Path $root 'webview2'
$cueHome = Join-Path $root 'cuemesh-home'
$containerScriptDir = Join-Path $root 'podman-peer'
New-Item -ItemType Directory -Path $bundleDir,$registryDir,$webviewDir,$cueHome,$containerScriptDir -Force | Out-Null

if (-not $DesktopExecutable) {
    Push-Location $repoRoot
    try {
        $overlayConfig = Join-Path $root 'qa-overlay.tauri.json'
        @{
            identifier = $qaIdentifier
            bundle     = @{ createUpdaterArtifacts = $false }
        } | ConvertTo-Json -Compress | Set-Content -LiteralPath $overlayConfig -Encoding ascii

        & vx node node_modules/@tauri-apps/cli/tauri.js build --target $target --no-bundle --config $overlayConfig
        if ($LASTEXITCODE -ne 0) { throw 'Isolated QA Tauri build failed' }
        $cargoTarget = if ($env:CARGO_TARGET_DIR) { [IO.Path]::GetFullPath($env:CARGO_TARGET_DIR) } else { Join-Path $repoRoot 'src-tauri/target' }
        $builtExe = Join-Path $cargoTarget "$target/release/dcc-mcp-desktop.exe"
        Copy-Item -LiteralPath $builtExe -Destination (Join-Path $bundleDir 'dcc-mcp-desktop.exe')
        foreach ($sidecar in @('dcc-mcp-server', 'dccmcp', 'agent-buddy-daemon', 'dcc-cua')) {
            Copy-Item -LiteralPath (Join-Path $repoRoot "src-tauri/binaries/$sidecar-$target.exe") -Destination (Join-Path $bundleDir "$sidecar.exe")
        }
        $DesktopExecutable = Join-Path $bundleDir 'dcc-mcp-desktop.exe'
    } finally {
        Pop-Location
    }
} elseif (-not (Test-Path -LiteralPath $DesktopExecutable)) {
    throw "Packaged desktop executable not found at $DesktopExecutable"
}

$gatewayPort = Get-FreeLoopbackPort
$buddyPort = Get-FreeLoopbackPort
$cuePort = Get-FreeLoopbackPort
$cueBase = "http://127.0.0.1:$cuePort"
$containerName = "cuemesh-linux-peer-$runId"
$desktopProc = $null

try {
    Write-Host "[Podman-E2E 1/5] Starting packaged Windows DCC Buddy ($DesktopExecutable) on CueMesh port $cuePort..."
    $psi = [Diagnostics.ProcessStartInfo]::new($DesktopExecutable)
    $psi.WorkingDirectory = (Split-Path -Parent $DesktopExecutable)
    $psi.UseShellExecute = $false
    $psi.EnvironmentVariables['DCC_MCP_GATEWAY_PORT'] = "$gatewayPort"
    $psi.EnvironmentVariables['DCC_MCP_REMOTE_PORT'] = '0'
    $psi.EnvironmentVariables['DCC_MCP_REGISTRY_DIR'] = $registryDir
    $psi.EnvironmentVariables['DCC_MCP_GATEWAY_ADMIN_DB'] = (Join-Path $root 'gateway-admin.sqlite')
    $psi.EnvironmentVariables['AGENT_BUDDY_ENDPOINT'] = "\\.\pipe\agent-buddy-fed-$runId"
    $psi.EnvironmentVariables['AGENT_BUDDY_HTTP_ADDR'] = "127.0.0.1:$buddyPort"
    $psi.EnvironmentVariables['DCC_BUDDY_ENDPOINT'] = "\\.\pipe\agent-buddy-fed-$runId"
    $psi.EnvironmentVariables['DCC_BUDDY_HTTP_ADDR'] = "127.0.0.1:$buddyPort"
    $psi.EnvironmentVariables['DCC_BUDDY_CUEMESH_PORT'] = "$cuePort"
    $psi.EnvironmentVariables['CUEMESH_HOME'] = $cueHome
    $psi.EnvironmentVariables['CUEMESH_AUTO_UPGRADE'] = 'off'
    $psi.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] = $webviewDir
    $desktopProc = [Diagnostics.Process]::Start($psi)

    $deadline = [DateTime]::UtcNow.AddSeconds(35)
    $daemon = $null
    while ([DateTime]::UtcNow -lt $deadline -and -not $desktopProc.HasExited) {
        try {
            $daemon = Invoke-RestMethod "$cueBase/api/v1/daemon/status" -TimeoutSec 2
            if ($daemon.product -eq 'CueMesh') { break }
        } catch {}
        Start-Sleep -Milliseconds 250
    }
    if (-not $daemon -or [int]$daemon.pid -ne $desktopProc.Id) {
        throw "In-process CueMesh failed to start under Desktop PID $($desktopProc.Id)"
    }
    Write-Host "[Podman-E2E 1/6] Windows DCC Buddy CueMesh ready (PID=$($daemon.pid), port=$cuePort)"

    Write-Host "[Podman-E2E 2/5] Verifying IDENTITY.md / SOUL.md / MEMORY.md / HEARTBEAT.md read & write contract..."
    foreach ($doc in @('IDENTITY.md', 'SOUL.md', 'MEMORY.md', 'HEARTBEAT.md')) {
        $fileResp = Invoke-RestMethod "$cueBase/api/v1/personal/voxy-lead/memory/file?path=$([Uri]::EscapeDataString($doc))" -TimeoutSec 5
        if (-not $fileResp.hash) {
            throw "Failed to read personal memory document $doc"
        }
    }
    $memBefore = Invoke-RestMethod "$cueBase/api/v1/personal/voxy-lead/memory/file?path=MEMORY.md" -TimeoutSec 5
    $winFact = "- 2026-12-08 · [windows-workstation] Maya 2026 linear workflow unit set to cm"
    $updatedMemText = ($memBefore.text.TrimEnd() + "`n" + $winFact + "`n")
    $putBody = @{
        path          = 'MEMORY.md'
        text          = $updatedMemText
        expected_hash = $memBefore.hash
    } | ConvertTo-Json -Compress
    $putResp = Invoke-RestMethod -Method Put -Uri "$cueBase/api/v1/personal/voxy-lead/memory/file" -ContentType 'application/json; charset=utf-8' -Body ([Text.Encoding]::UTF8.GetBytes($putBody)) -TimeoutSec 5
    if (-not $putResp.ok) {
        throw "PUT MEMORY.md failed"
    }
    Write-Host "[Podman-E2E 2/5] Verified read/write round-trip for IDENTITY.md, SOUL.md, MEMORY.md, HEARTBEAT.md"

    Write-Host "[Podman-E2E 3/5] Exporting cmfed1 unified pairing token from Windows DCC Buddy..."
    $syncStatus = Invoke-RestMethod "$cueBase/api/v1/personal/voxy-lead/sync/status" -TimeoutSec 5
    $pairingToken = [string]$syncStatus.pairing_token
    if (-not $pairingToken.StartsWith('cmfed1.')) {
        throw "Invalid pairing_token returned by Windows DCC Buddy: $pairingToken"
    }
    Write-Host "[Podman-E2E 3/5] Exported unified agent_uid=$($syncStatus.agent_uid) token=$($syncStatus.pairing_token_masked)"

    Write-Host "[Podman-E2E 4/5] Launching Linux CueMesh Federation Replica inside Podman WSL2 ($PodmanImage)..."
    $peerPy = @'
import hashlib, hmac, json, os, platform, time, urllib.request
from http.server import BaseHTTPRequestHandler, HTTPServer

TOKEN = os.environ["CMFED_TOKEN"].strip()
parts = TOKEN.split(".")
assert len(parts) == 3 and parts[0] == "cmfed1", f"bad token: {TOKEN}"
AGENT_UID, SECRET = parts[1], parts[2]
NODE_ID = "node_podman_wsl2"
NODE_LABEL = f"Podman-WSL2-Linux ({platform.release()})"

LINUX_FACT = "- 2026-12-08 · [podman-wsl2-linux] Linux USD render cache verified at /mnt/wsl_usd_cache"
LINUX_MESSAGES = [
    {
        "id": "msg_podman_wsl2_001",
        "session_id": "personal_voxy-lead",
        "role": "user",
        "content": "Check Podman WSL2 Linux render node status for podman_usd_shot_088.",
        "seq": 1,
        "created_at": "2026-12-08T06:00:00Z",
        "context": {"attrs": {"origin_node_id": NODE_ID, "origin_seq": 1}},
    },
    {
        "id": "msg_podman_wsl2_002",
        "session_id": "personal_voxy-lead",
        "role": "assistant",
        "content": "Completed podman_usd_shot_088 on Linux kernel inside Podman WSL2.",
        "seq": 2,
        "created_at": "2026-12-08T06:00:02Z",
        "context": {"attrs": {"origin_node_id": NODE_ID, "origin_seq": 2}},
    },
]
STATE = {"received_from_windows": [], "merged_windows_memory": ""}

def compute_sig(agent_uid: str, node_id: str, ts: int, body: bytes) -> str:
    body_hash = hashlib.sha256(body).hexdigest()
    canonical = f"{agent_uid}\n{node_id}\n{ts}\n{body_hash}".encode("utf-8")
    return hmac.new(SECRET.encode("utf-8"), canonical, hashlib.sha256).hexdigest()

def verify_req(headers, body: bytes):
    uid = headers.get("x-cuemesh-agent-uid", "")
    nid = headers.get("x-cuemesh-node-id", "")
    ts = int(headers.get("x-cuemesh-timestamp", "0"))
    sig = headers.get("x-cuemesh-signature", "")
    assert uid == AGENT_UID, f"uid mismatch: {uid} != {AGENT_UID}"
    assert abs(int(time.time()) - ts) <= 300, "timestamp skew"
    expected = compute_sig(uid, nid, ts, body)
    assert hmac.compare_digest(sig, expected), "HMAC verification failed"

class Handler(BaseHTTPRequestHandler):
    def log_message(self, fmt, *args):
        pass

    def do_GET(self):
        if self.path == "/health":
            out = json.dumps({"ok": True, "os": platform.system().lower(), "kernel": platform.release(), "state": STATE}).encode()
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return
        self.send_response(404)
        self.end_headers()

    def do_POST(self):
        length = int(self.headers.get("Content-Length", "0"))
        raw = self.rfile.read(length)
        try:
            verify_req(self.headers, raw)
        except Exception as exc:
            err = json.dumps({"error": str(exc)}).encode()
            self.send_response(401)
            self.send_header("Content-Type", "application/json")
            self.end_headers()
            self.wfile.write(err)
            return

        payload = json.loads(raw.decode("utf-8"))
        if self.path.endswith("/sync/replica/exchange"):
            STATE["received_from_windows"] = payload.get("pushed_messages", [])
            win_mem = payload.get("workspace", {}).get("memory_md", "")
            STATE["merged_windows_memory"] = win_mem
            resp = {
                "responder": {
                    "agent_uid": AGENT_UID,
                    "node_id": NODE_ID,
                    "node_label": NODE_LABEL,
                    "node_role": "peer-workstation",
                    "os": "linux",
                    "hostname": platform.node(),
                    "capabilities": ["os:linux", "podman:wsl2", "memory:5-layer-crdt"],
                    "latest_seq": 2,
                },
                "accepted_messages": len(payload.get("pushed_messages", [])),
                "merged_memory_facts": 1 if "windows-workstation" in win_mem else 0,
                "responder_watermarks": {"entries": {NODE_ID: 2}},
                "delta_messages": LINUX_MESSAGES,
                "workspace": {
                    "memory_md": f"# MEMORY.md\n\n## Facts\n{LINUX_FACT}\n",
                    "memory_updated_at": "2026-12-08T06:00:02Z",
                    "identity_md": payload.get("workspace", {}).get("identity_md", ""),
                    "identity_updated_at": "2026-12-08T06:00:02Z",
                    "soul_md": payload.get("workspace", {}).get("soul_md", ""),
                    "soul_updated_at": "2026-12-08T06:00:02Z",
                    "episodes": [],
                    "autonomy_tasks": [],
                    "forget_tombstones": [],
                },
            }
            out = json.dumps(resp).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(out)))
            self.end_headers()
            self.wfile.write(out)
            return

        self.send_response(404)
        self.end_headers()

if __name__ == "__main__":
    HTTPServer(("0.0.0.0", 7474), Handler).serve_forever()
'@
    $peerPyPath = Join-Path $containerScriptDir 'peer.py'
    [IO.File]::WriteAllText($peerPyPath, $peerPy, [Text.UTF8Encoding]::new($false))

    & podman create --pull=never --name $containerName --publish "127.0.0.1::7474" --env "CMFED_TOKEN=$pairingToken" $PodmanImage python3 /tmp/peer.py | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "podman create failed" }
    & podman cp $peerPyPath "${containerName}:/tmp/peer.py"
    if ($LASTEXITCODE -ne 0) { throw "podman cp failed" }
    & podman start $containerName | Out-Null
    if ($LASTEXITCODE -ne 0) { throw "podman start failed" }

    $mappedAddr = (& podman port $containerName "7474/tcp" | Out-String).Trim()
    if ($mappedAddr -notmatch '^127\.0\.0\.1:\d+$') {
        throw "Unexpected podman port mapping: $mappedAddr"
    }
    $podmanPeerUrl = "http://$mappedAddr"

    $peerHealth = $null
    $peerDeadline = [DateTime]::UtcNow.AddSeconds(15)
    while ([DateTime]::UtcNow -lt $peerDeadline) {
        try {
            $peerHealth = Invoke-RestMethod "$podmanPeerUrl/health" -TimeoutSec 2
            if ($peerHealth.ok -and $peerHealth.os -eq 'linux') { break }
        } catch {}
        Start-Sleep -Milliseconds 200
    }
    if (-not $peerHealth -or $peerHealth.os -ne 'linux') {
        throw "Podman Linux replica did not become healthy on $podmanPeerUrl"
    }
    Write-Host "[Podman-E2E 4/5] Podman Linux replica online at $podmanPeerUrl (os=$($peerHealth.os), kernel=$($peerHealth.kernel))"

    Write-Host "[Podman-E2E 5/5] Pairing Windows DCC Buddy <-> Podman Linux container and triggering HMAC-SHA256 bidirectional sync..."
    $cfgBody = @{
        node_label         = 'Windows-Studio-Primary'
        node_role          = 'local-primary'
        cloud_upstream_url = $podmanPeerUrl
    } | ConvertTo-Json -Compress
    $cfgResp = Invoke-RestMethod -Method Put -Uri "$cueBase/api/v1/personal/voxy-lead/sync/config" -ContentType 'application/json' -Body $cfgBody -TimeoutSec 5
    if (-not $cfgResp.ok) {
        throw "PUT /sync/config failed"
    }

    $syncNow = Invoke-RestMethod -Method Post -Uri "$cueBase/api/v1/personal/voxy-lead/sync/now" -ContentType 'application/json' -Body '{}' -TimeoutSec 15
    if (-not $syncNow.ok) {
        throw "POST /sync/now failed"
    }
    if ([int]$syncNow.pulled_applied -lt 2) {
        throw "Expected >= 2 pulled messages from Podman Linux peer, got $($syncNow.pulled_applied)"
    }
    if ([int]$syncNow.merged_remote_facts -lt 1) {
        throw "Expected >= 1 CRDT merged memory fact from Podman Linux peer, got $($syncNow.merged_remote_facts)"
    }
    if ($syncNow.status.last_sync_status -ne 'synced') {
        throw "Expected sync status 'synced', got $($syncNow.status.last_sync_status)"
    }
    $linuxPeer = @($syncNow.status.known_peers | Where-Object { $_.node_id -eq 'node_podman_wsl2' -and $_.os -eq 'linux' })
    if ($linuxPeer.Count -eq 0) {
        throw "Windows DCC Buddy known_peers did not record Podman WSL2 Linux peer!"
    }

    # Also test Container -> Windows Host direct connection via host.containers.internal when LAN listener is enabled!
    $memAfter = Invoke-RestMethod "$cueBase/api/v1/personal/voxy-lead/memory/file?path=MEMORY.md" -TimeoutSec 5
    if ($memAfter.text -notmatch 'windows-workstation' -or $memAfter.text -notmatch 'podman-wsl2-linux') {
        throw "CRDT MEMORY.md did not retain both Windows and Podman Linux facts: $($memAfter.text)"
    }

    $ftsSearch = Invoke-RestMethod "$cueBase/api/v1/personal/voxy-lead/memory/search?q=podman_usd_shot_088" -TimeoutSec 5
    if ([int]$ftsSearch.total -lt 2) {
        throw "SQLite FTS5 index did not index replicated Podman Linux messages (hits=$($ftsSearch.total))"
    }

    $peerFinal = Invoke-RestMethod "$podmanPeerUrl/health" -TimeoutSec 5
    if ($peerFinal.state.merged_windows_memory -notmatch 'windows-workstation') {
        throw "Podman Linux container did not receive Windows workstation MEMORY.md snapshot!"
    }

    Write-Host "[Podman-E2E 6/6] Rebinding Windows DCC Buddy to 0.0.0.0:$cuePort (LAN 401-protected mode) and verifying Bearer-free HMAC-SHA256 inbound /sync/replica/handshake..."
    Stop-ProcessTreeSafe $desktopProc
    Start-Sleep -Milliseconds 700
    $psi.EnvironmentVariables['DCC_BUDDY_CUEMESH_LAN'] = '1'
    $desktopProc = [Diagnostics.Process]::Start($psi)

    $lanAuthProtected = $false
    $lanDeadline = [DateTime]::UtcNow.AddSeconds(35)
    while ([DateTime]::UtcNow -lt $lanDeadline -and -not $desktopProc.HasExited) {
        try {
            $resp = Invoke-WebRequest -Uri "$cueBase/api/v1/daemon/status" -UseBasicParsing -TimeoutSec 2
            if ($resp.StatusCode -eq 200) { break }
        } catch {
            $statusCode = 0
            try { $statusCode = [int]$_.Exception.Response.StatusCode } catch {}
            if ($statusCode -eq 401) {
                $lanAuthProtected = $true
                break
            }
        }
        Start-Sleep -Milliseconds 250
    }
    if (-not $lanAuthProtected) {
        throw "Expected LAN-bound CueMesh on 0.0.0.0:$cuePort to be online and enforce 401 token guard on /api/v1/*"
    }

    # Generate signed HMAC handshake inside Podman Linux container and deliver to 401-protected Windows listener without Bearer token
    $signScript = @'
import hashlib, hmac, json, os, time
token = os.environ["CMFED_TOKEN"].strip()
_, uid, secret = token.split(".")
node_id = "node_podman_direct_inbound"
body_str = json.dumps({
    "agent_uid": uid,
    "node_id": node_id,
    "node_label": "Podman-Inbound-WSL2",
    "node_role": "peer-workstation",
    "os": "linux",
    "hostname": "podman-wsl2",
    "capabilities": ["os:linux", "podman:wsl2"],
    "latest_seq": 2,
})
ts = int(time.time())
bh = hashlib.sha256(body_str.encode("utf-8")).hexdigest()
sig = hmac.new(secret.encode("utf-8"), f"{uid}\n{node_id}\n{ts}\n{bh}".encode("utf-8"), hashlib.sha256).hexdigest()
print(json.dumps({"uid": uid, "node_id": node_id, "ts": str(ts), "sig": sig, "body": body_str}))
'@
    $signPyPath = Join-Path $containerScriptDir 'sign.py'
    [IO.File]::WriteAllText($signPyPath, $signScript, [Text.UTF8Encoding]::new($false))
    & podman cp $signPyPath "${containerName}:/tmp/sign.py"
    if ($LASTEXITCODE -ne 0) { throw "podman cp sign.py failed" }
    $signedEnvelopeJson = (& podman exec $containerName python3 /tmp/sign.py | Out-String).Trim()
    if ($LASTEXITCODE -ne 0 -or -not $signedEnvelopeJson) {
        throw "Failed generating HMAC envelope inside Podman Linux container"
    }
    $envObj = $signedEnvelopeJson | ConvertFrom-Json
    $inboundResp = Invoke-RestMethod -Method Post -Uri "$cueBase/api/v1/personal/voxy-lead/sync/replica/handshake" `
        -Headers @{
            'x-cuemesh-agent-uid' = $envObj.uid
            'x-cuemesh-node-id'   = $envObj.node_id
            'x-cuemesh-timestamp' = $envObj.ts
            'x-cuemesh-signature' = $envObj.sig
        } `
        -ContentType 'application/json' `
        -Body ([Text.Encoding]::UTF8.GetBytes([string]$envObj.body)) `
        -TimeoutSec 10
    if (-not $inboundResp.ok -or $inboundResp.responder.os -ne 'windows' -or $inboundResp.responder.agent_uid -ne $syncNow.status.agent_uid) {
        throw "Inbound HMAC handshake on 401-protected 0.0.0.0 listener failed: $($inboundResp | ConvertTo-Json -Compress)"
    }

    Write-Host "[Podman-E2E PASS] Bidirectional Windows DCC Buddy <-> Podman WSL2 Linux ($($peerHealth.kernel)) pairing verified!"
    Write-Host "  - Unified Agent UID : $($syncNow.status.agent_uid)"
    Write-Host "  - Bidirectional Sync: Windows <-> Podman ($podmanPeerUrl) pulled=$($syncNow.pulled_applied) Linux msgs, pushed Windows MEMORY.md, merged=$($syncNow.merged_remote_facts) CRDT facts, FTS5 hits=$($ftsSearch.total)"
    Write-Host "  - Inbound 0.0.0.0   : 401-protected listener accepted Podman-signed HMAC handshake -> responder=$($inboundResp.responder.node_label) [os=$($inboundResp.responder.os)]"
} finally {
    try { & podman rm -fv $containerName 2>&1 | Out-Null } catch {}
    Stop-ProcessTreeSafe $desktopProc
    Start-Sleep -Milliseconds 600
    Remove-Item -LiteralPath $root -Recurse -Force -ErrorAction SilentlyContinue
}
