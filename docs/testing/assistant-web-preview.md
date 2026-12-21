# Stage DCC Buddy web files in a portable desktop preview

This is an opt-in **build-time** consumer of a static ZIP from
[dcc-mcp/dcc-assistant](https://github.com/dcc-mcp/dcc-assistant). It adds the
upstream files to the Windows portable preview's `web/` directory. The private
CueMesh process can serve them over HTTP. The Desktop main window, tray and pet
still load the existing embedded pages. No new Tauri command or capability,
remote webview, runtime download or automatic account pairing is involved.

## Build and check

1. Select a specific trusted upstream release. Independently review its source
   and provenance and obtain the release ZIP's SHA-256 from an authenticated or
   reviewed pin. **A hash computed from an unknown download is not a trust
   decision.** The build takes a local file and expected digest; it never selects
   `latest`, downloads a URL or reads a digest from the archive. No release is
   pinned in this repository yet. For local integration testing, use a ZIP built
   from a reviewed upstream checkout; identify such a build as a non-release.
2. Use the same `cuemesh.exe` and toolchain as for a normal portable preview,
   with support for `CUEMESH_WEB_DIR`. From the Desktop checkout run:

   ```powershell
   vx just test-assistant-web
   vx just desktop-preview-windows-assistant "$cueMeshExecutable" "$newOutputDirectory" "$releaseZip" "$reviewedSha256"
   ```

   The ZIP must contain a non-empty `index.html` at its **root** and relative
   asset paths, not a surrounding `dist/` folder. The stager copies files
   unchanged and rejects links, conflicting or non-portable paths and oversized
   archives (64 MiB compressed / 192 MiB expanded; at most 8192 entries). It
   stages into a fresh directory before publishing and never overlays an old
   build. `build-manifest.json` records `assistant_web.archive_sha256`.
3. Extract the portable preview as usual. Leave `CUEMESH_WEB_DIR` unset so
   `start-preview.ps1` selects the package's `web/`; run its existing launcher.
   On a compatible CueMesh, the root of the launcher's verified loopback HTTP
   endpoint serves that directory. Observe the actual release page and relative
   assets in an ordinary browser using the endpoint reported by your own runtime;
   do not navigate a privileged Tauri window there. A static preview does not
   establish a Personal Agent session. Test the desktop's native main/tray/pet
   separately. To roll back, rebuild into a fresh output directory with the
   original `desktop-preview-windows` recipe (no Assistant parameters).

## Trust and remaining gates

CueMesh's [HTTP router](https://github.com/dcc-mcp/cuemesh/blob/5fefeef42e48a043cc92930e5f31246239393cd6/crates/cuemesh-server/src/lib.rs)
and [web handler](https://github.com/dcc-mcp/cuemesh/blob/5fefeef42e48a043cc92930e5f31246239393cd6/crates/cuemesh-server/src/web_chat.rs)
distinguish serving the public shell from authorizing an API call. The portable
launcher requires a matching private loopback process with `token_required` and
probes the API with its own credential. That credential is not passed into the
web bundle. The existing server controls browser authentication, origin policy
and pairing; this build does not widen CORS or deliver a browser session. A
paired page can act with its existing browser authority, so only **trusted**
application code belongs in this web root. Build-time verification is not a
runtime tamper check; distribute the preview through a trusted packaging path.

The native `cuemesh_request` transport already supports DCC inventory/context,
conversations, runs and approval decisions. It is not a credential broker for a
DCC webview. Before switching Desktop's default, verify a released asset,
parity with the current conversation UI, an authenticated host-scoped adapter,
concurrent instance isolation, cancellation and rollback on both hosts. Never
pass a bearer token in a URL, persist it in shared JavaScript or allow a page to
invoke arbitrary Tauri commands. See [Desktop #32](https://github.com/dcc-mcp/dcc-mcp-desktop/issues/32)
and [shared frontend #1](https://github.com/dcc-mcp/dcc-assistant/issues/1).
