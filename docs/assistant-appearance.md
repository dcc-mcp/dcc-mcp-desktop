# DCC Buddy assistant appearance

## Sources and settings

Desktop packages local assets from the DCC-MCP artwork studio, Studio 0.2.0-rc.1. The 27 transparent 256 × 256 WebPs in `public/branding/portraits` mirror the first-party generated assets in `studio/portraits`. Studio records each source grid, SHA-256 and crop in `classic.json`, `fold.json` and `chick.json`. The original face reference is `studio/art/sources/faces.png` (SHA-256 `0379192d2e8979095d3f1fe43d528784266f00d6a45df8c826e17098eeead5d2`). The three portrait families use the existing `classic`, `fold` and `chick` settings. The existing SVG companions come from `studio/pets`. The seven specialist choices stay available. Skin selection never changes a protocol role.

The desktop application tile and compatibility lockups use `studio/brand/desktop`. The companion emblem and matching wordmarks use `studio/brand/buddy`. Both carry the DCC Buddy name. Existing repository, executable, service and IPC identifiers remain compatible. The appearance tests verify the portrait and brand file sets by SHA-256, including the filenames.

The workbench reads the saved v2 skin and, if missing, migrates just the valid skin from v1. Custom agent avatars take priority. The splash and companion read the same skin keys. Execution state is never restored from preferences, cached threads or saved tool traces.

## Engineering workspace and motion

DCC Buddy 研发工作台 retains the stored `codex-dots` ID, layout overrides, chat skin and per-user avatar. The pinned assistant opens the personal conversation. Its adjacent count opens the existing goals drawer. The pinned entry never borrows a side conversation's tool state. The header shows the open thread, with its own status and profile action. Background work keeps a portrait. A new chat has its own history.

Only designated personal surfaces and the latest streaming lead reply opt into the shared player. History uses lazy static images. Custom avatars bypass portrait playback. Each of classic, fold and chick ships with ten sheets (the states below, with separate MCP and CUA sheets). Each transparent WebP contains 12 columns by 10 rows of 128 px cells in row-major order. The shared player advances by elapsed time at 60 Hz over two seconds, plays success and failure once, and suspends work outside the viewport or in a hidden document. Reduced motion, low battery, unavailable canvas and decode failures retain the static expression.

The version and individual SHA-256 values in `src/lib/portraitAssets.json` identify the reviewed files. The offline bundle contains 27 static portraits, 30 motion sheets and their Studio manifest. The sync checks the manifest's grid, playback rules, character and state lists, byte lengths, frame counts and SHA-256 values before copying. Each WebP is pinned byte-for-byte. The manifest uses LF for hashing across checkouts. Refresh only from a reviewed local Studio checkout. The source path for each sheet is `studio/portraits/motion/<profile>/<state>.webp`.

```sh
node scripts/portrait-assets.mjs --sync "$ARTWORK_ROOT" --motion
node scripts/portrait-assets.mjs --check
node scripts/vendor-conversation.mjs ../dcc-assistant --check
node node_modules/vite/bin/vite.js build
node scripts/portrait-assets.mjs --check dist
```

Vite copies the pinned public tree into Tauri's frontend distribution. The Windows preview script verifies both trees. Builds do not read a sibling checkout or fetch artwork. The static frame remains the fallback for optional playback. To verify an actual Windows installer without launching it, extract the NSIS archive with 7-Zip into an empty folder. Run `node scripts/check-embedded-portraits.mjs <extracted-desktop-exe> <tauri-codegen-assets-dir>` against its matching Cargo build. Locate the second argument under `build/dcc-mcp-desktop-*/out/tauri-codegen-assets`. The check requires each portrait URL and its compressed bytes in the executable and compares the decoded content with the pinned inventory. This does not validate signatures, sidecars, installation or device performance.

### Assistant portrait motion

Settings → Appearance → Assistant portrait motion uses a native radio group. The default `system` observes the OS reduced-motion setting, including changes while the app is open. Only an explicit `on` bypasses that media query for live assistant portraits. `off` removes the motion canvas immediately. All three settings preserve state text, static history, skin, custom avatars and unrelated animations. Hidden views and low battery still suspend playback.

Desktop stores just this value under `dcc_buddy_portrait_motion_v1`. Missing or invalid values follow the OS. Other same-origin windows pick up storage events. If the host disallows storage, the choice lasts for this window's session. Desktop never writes an OS preference.

## Conversations

Desktop uses the shared `Persona` renderer, with a local adapter for image selection and translated status. The main workbench and CueMesh chat observe live run pages. Each watcher checks the run, session, attempt, event order and tool ID before publishing a state. Changes within one page are applied together.

| Evidence | Appearance |
| --- | --- |
| No foreground run | Neutral portrait with an occasional blink |
| Prompt accepted or thought delta | Thinking |
| Search tool identifier or search kind | Searching |
| Unclassified or ordinary tool | Executing portrait |
| Reply delta | Speaking |
| Pending approval | Waiting, with the existing decision controls |
| Confirmed completion or failure | Brief success or failure expression, with the response or error retained |
| Running MCP or CUA invocation | The selected character's work pet |

A tool start must have a matching run ID and a non-empty tool ID. Desktop uses CueMesh’s optional `tool_transport` first. An MCP event with `kind: "cua"` selects the CUA motion. Native commands, file changes and searches keep the portrait, even if a command is spelled exactly like a qualified MCP identifier. Older producers must provide an explicit MCP or CUA kind. A qualified name such as `mcp__server__tool` alone stays in the executing state. It never searches titles, prompts, transcript text or error messages for product keywords. The embedded Codex and Claude adapters now publish typed events. Older adopted services that supply only bare names retain the executing portrait. A completion can retire a call but cannot initiate a transformation.

Concurrent calls retire independently. Approval, cancellation, retry, disconnect and watcher cleanup remove the work pet. A different conversation cannot inherit it. The tray uses the sanitized, versioned quick-panel snapshot. The companion requests the current selection and state on subscription. Changing state does not open a companion window. With the default preference, reduced motion keeps the state frame and text without movement or blinking.

## Image handling

The personal timeline and CueMesh thread use the same gallery. Desktop accepts the host's bounded PNG, JPEG and WebP payloads. It stores the IDs of successfully uploaded images under `context.attrs.desktop_image_ids` and reads existing `reference_image_id` values. The extra list is for display only and does not change the model's reference selection. The workbench requests references from their own session near the viewport. A missing or mismatched ID cannot display an image from another session. Links in replies require an explicit action to open. A legacy message with only a text path cannot restore an inline gallery.

## CueMesh upgrade procedure

Desktop pins CueMesh 0.8.1 at `d0ce2076fc46bf24cd093f8da5c67568e9fdea7d`, the merge commit of [CueMesh #81](https://github.com/dcc-mcp/cuemesh/pull/81). The desktop application embeds CueMesh through four direct Rust crates. The server also brings in `cuemesh-adapters` and `cuemesh-lifecycle`. An adopted service or a portable preview using a separate `cuemesh.exe` must provide the new event fields independently.

CueMesh 0.8 distinguishes `can_chat` from the optional `available` and `available_pending` runtime probe fields. An MCP-only agent can be available without accepting prompts. Provider-specific readiness checks still apply. When older servers omit the new fields, Desktop keeps its capability-based fallback.

For future updates:

1. Wait for the transport change to be on the upstream default branch. Use `gh pr view <number> --repo dcc-mcp/cuemesh --json state,mergeCommit` to identify the merged commit, including a squash merge. Check its full 40-character SHA and the source at that revision for `tool_transport` and `kind`. Verify the upstream tests, including `vx cargo test --locked -p cuemesh-server --lib tool_activity` from a checkout of that revision.
2. In `src-tauri/Cargo.toml`, change the four CueMesh `rev` values together to the verified SHA. Leave other Git dependencies alone. Use a reachable commit even when the release tag points somewhere else.
3. From the Desktop root, run `vx cargo metadata --manifest-path src-tauri/Cargo.toml --format-version 1` to resolve the new source. Review `git diff -- src-tauri/Cargo.toml src-tauri/Cargo.lock`. All six CueMesh packages must have one source ending in `?rev=<sha>#<sha>`. Do not replace the Desktop lockfile with CueMesh's workspace lockfile.
4. Verify the resolved graph with `vx cargo metadata --locked --offline --manifest-path src-tauri/Cargo.toml --format-version 1` after dependency caching. Run the Desktop build, tests and native gate for each target. Verify the packaged runtime's actual session events with a native command, an MCP call and a scoped UI-control task. Preserve the older producer fallback for adopted services.

## Embedded hosts

The personal workbench accepts `?surface=auroraview&dcc=…`, `?surface=dcc-dock&dcc=…` and `?dccHost=…`. The explicit `dccHost` takes precedence. A bare `dcc` query, chat message, tool target or previous session cannot theme a standalone window.

An explicit skin or custom image takes precedence over the host's default portrait. The host specialty is a presentation hint and never changes routing or permission checks.

The shared Studio host catalog matches declared names and aliases, ignoring case, spaces, underscores, hyphens and recognized version or executable suffixes. Gateway routing keeps its existing catalog normalization. Missing or unknown host IDs retain the independent DCC Buddy palette. Recognized docks receive the following attributes on the workbench root.

| Attribute | Purpose |
| --- | --- |
| `data-dcc-host` | Canonical Studio profile ID |
| `data-dcc-theme` | Native light or dark scheme, falling back to the profile default |
| `data-dcc-density` and `data-dcc-compact` | Profile spacing and width threshold in CSS pixels |
| `data-dcc-surface`, `data-dcc-input` and `data-dcc-specialty` | Panel family, input style and preferred specialty |
| `data-dcc-dock` | Left, right, bottom or floating placement |
| `data-dcc-submit` | Enter or Ctrl/Command + Enter |

The dock uses the shared `header`, `panel`, `thread`, `composer`, `toolbar` and `send` slots. Node editors and timelines can use plain Enter for newlines. Text composition and global host shortcuts stay with the host. Narrow panels collapse secondary controls, pen profiles enlarge targets and bottom docks limit the composer height and put the composer beside the transcript at 560 CSS pixels and wider. Display scaling follows CSS pixels. A native font size declared as `device-px` requires a valid `dpi` and is converted once. A host-reserved shortcut cannot be reassigned locally.

An embedding host can supply the shared `HostAppearance` object in `window.__DCC_BUDDY_HOST_APPEARANCE__` before mounting or dispatch `dcc-buddy:host-appearance` with the object as its event detail. Desktop accepts only the mounted profile's ID, validated colors, font, font size, scheme, submit mode and up to four approved read-only label/value pairs. Omit paths, handles and scene objects from these fields. The context disclosure is absent when no fields are supplied. The bridge is optional and grants no host-control capability. No native provider is required for the local profile defaults.

## Shared code and checks

Edit shared conversation files in `dcc-assistant`. Sync the reviewed local source and verify the digest in `src/vendor/conversation/SOURCE` before building.

```sh
node scripts/vendor-conversation.mjs ../dcc-assistant
node scripts/vendor-conversation.mjs ../dcc-assistant --check
vx node --test tests/studio-identity.test.mjs tests/tray-quick-panel.test.mjs
vx node node_modules/vitest/vitest.mjs run src/lib/assistantExecution.test.ts src/components/AssistantAvatar.test.ts src/components/AssistantMotion.test.ts src/lib/portraitMotion.test.ts src/windows/main/settings/PortraitMotionControl.test.ts src/platform/dockTheme.test.ts
```

The offline checks cover file integrity, state transitions and server-rendered markup. Native host layout, DPI, pointer input and final visual approval require separate review.

## Live conversation surfaces

The latest active reply, mobile header and companion window all use the
shared conversation player. Switching the mobile conversation drawer pauses
its covered header. Closing the drawer restores the active thread. The
preview action navigates to the mobile artifacts tab without changing the
desktop split. On completion a 36 px author slot keeps its position when
the portrait becomes static.

The shared activity indicator in dcc-assistant uses three decorative dots
beside a single readable label. Its 1.2 second cycle uses opacity and
transform with 150 ms phase offsets. The host supplies its semantic colour.
Reduced motion and forced colours show a static mark. Waiting for approval,
failure and cancellation stop the busy cue. Ordinary typing and search
never send dispatch events.

Earlier messages retain a scroll anchor while new output grows below the
reader. Streaming long Markdown coalesces appends at 80–240 ms intervals
and reuses completed prose where it is safe. Ambiguous blocks keep their
original parser. A replacement or the end of streaming always renders the
full current message. Tray publishing compares only its bounded public
snapshot, independently of reply text.

## Verification

Use the unit tests for synthetic refresh intervals, pagination, approval,
retry, mobile navigation and stream replacement. Inspect the actual host
before reporting display throughput. The 60 Hz timeline describes the
authored source. In the [isolated WebView2 benchmark](https://github.com/dcc-mcp/artwork/blob/93d5f7b55ddb6877c1e3857d3e64252e6b17d667/studio/portraits/benchmark.json)
the remote, non-foreground window received about 32 callbacks per second.
The renderer skips missed frames and never changes OS preferences.
