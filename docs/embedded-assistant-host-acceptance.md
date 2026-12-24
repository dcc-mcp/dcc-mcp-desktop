# DCC Buddy host acceptance

The observations below apply to the earlier integration bundle only. Check the [motion preview contract](embedded-assistant-v1.md#local-preview-bundles) for the current candidate.

The earlier integration preview used one shared Chromium 90-compatible [web source revision](https://github.com/dcc-mcp/dcc-assistant/commit/4ffb0219b993012e86cd180c9955167a1ae3ffde). Its `dcc-assistant-web-0.1.0.zip` has SHA-256 `11b3018e1251218a355ab3ef6ded7e3ac9701762fc336c629fa2af58ee6892f2`. A clean build with Node 24.11.1, the committed lockfile and all license files reproduced all 11 archive entries and the same 313,689 bytes.

## Scope of these results

Each native run used DCC-CUA 1.26.0 with an exact process and window for input. The instrumented runner includes a capture acknowledgement fix. The main workstation used Windows at 200% scale. Tests used disposable scenes. Desktop and the four primary editors consumed the same web ZIP, with evolving native packages. These are integration observations, separate from the release gates for the new independently installed plugins.

| Surface | Confirmed behavior | Outstanding checks |
| --- | --- | --- |
| Desktop | Shared preview and native Unreal level reads. The main window was revealed by frontend readiness in both release samples. A normal exit withdrew the listener. | Measure the latest lazy-window startup and confirm real voice-provider connection. |
| Maya | A read started in A. B was confirmed in front before the next two receipts, which remained bound to A. | Repeat with the independent SDK wheel and typed AuroraView owner. |
| Houdini | A 21.0.631 floating tool opened, resized and read the correct HIP. The reference picker selected the previous conversation. | Verify the installed Python Panel and floating entry against the new adapter. |
| 3ds Max | 2022 native dock, real main-thread message pump, resizing and an exact scene receipt. | Replay the new macro and optional standalone entry through the independent AuroraView adapter. |
| Unreal 5.5.4 | Native CEF dock and Desktop preview inspected the same editor. A resized Skill and pasted reference image reached the model. | Verify the newly packaged menu and measure presentation frames. |
| Unreal 4.18.3 | Win64 WebView2, native session creation, repeated level reads, narrow layout, Skills, Ctrl+V image recognition and session selection. | Verify the native file dialog, private CPython kit in a licensed editor and presentation cadence. |
| Blender | An earlier build rendered the connected floating panel and pasted an image. Current add-on install and lifecycle tests pass without Blender. | Repeat GUI acceptance with the current ZIP and matching runtime. |

## Native replay on 2026-12-12

The preview revisions differ in the host wrappers and broker. Use the [shared SDK installation instructions](https://github.com/dcc-mcp/dcc-assistant-host/blob/main/docs/quickstart.md) to reproduce a fresh deployment.

- **Maya A/B on the current ZIP** used PID `116536`, main HWND `4344202`,
  panel HWND `2648504`, sidecar PID `88764` and UUID
  `19fa53e1-e4dd-4f0f-95f7-cd5def4bf205` for A. B used PID `96196`,
  HWND `4615708`, sidecar PID `115048` and UUID
  `4503ec31-362e-47b6-8993-c1b60f183fda`. The first activation was refused,
  so the test created a fresh conversation in A. After the second submission,
  the exact B window took focus in 376 ms. At that point the log contained
  four prior receipts. The next two were `maya_scene__list_objects` and
  `maya_scene__get_session_info` for A. DCC-CUA independently verified B
  was still in front. A's response named `Assistant_Scene_A.ma`, five
  objects and `assistant_fixture_A`. Both test processes and both sidecars
  exited. The isolated Gateway returned zero instances.
- **Maya A on the previous ZIP** used PID `134680`, main HWND `813348`, floating HWND `7694524`,
  sidecar PID `70248` and UUID `7ab12fa3-5fdb-4492-af14-f362b98799b7`.
  Its child WebView omitted both navigation signals. A challenge after the
  native show returned verified the exact local document. Qt reported 192
  logical DPI and a device ratio of 1. A 184-pixel dock left only 92 CSS px.
  The same dock floated at 720 physical pixels (360 CSS px).
- **Maya B** used PID `111528`, HWND `10626222`, sidecar PID `142120` and
  UUID `8120b82d-3d69-4fb4-bf1a-63b6ff86a53a`. DCC-CUA confirmed B in front
  581 ms after A submitted the starter. One A receipt already existed. The
  subsequent `maya_scene__list_objects` and `maya_scene__get_session_info`
  receipts both named A's PID and full UUID. A's answer showed
  `Assistant_Scene_A.ma`, `assistant_fixture_A` and the four default cameras.
  A second foreground check still identified B. Both hosts and their sidecars
  exited, leaving zero entries in the isolated Gateway.
- **Unreal standalone** on the previous ZIP used PID `64556`, HWND `158292`,
  UUID `bafec523-7411-4b39-9174-63acccfaab58`. The packaged helper launched
  automatically. The native read returned `Untitled_1` and 138 Actors. A
  second turn recognized a clipboard PNG as `Q47`. The editor exited and
  the idle service retired its discovery file.
- **Unreal and Desktop** on the current ZIP used editor PID `70108`, dock HWND
  `216160`, UUID `53ba24aa-9fa6-44db-b8a8-d1d4cb83ff48`, Desktop PID
  `129076` and preview HWND `1145520`. Both clients established their own
  conversations. Gateway tool receipts for `unreal_level__get_level_info`
  matched the same PID and UUID. The UE input retained its selected
  `Unreal level` Skill on resize. Ctrl+V attached a neutral `image.png`.
  One turn returned `Q47`, `Untitled_1` and 138 Actors. The smallest pane
  showed all four add-menu choices. The prior-session picker was disabled
  because no second eligible conversation was available in that grant.
  The isolated hosts were reclaimed with scoped DCC-CUA termination.
  This run does not establish graceful Desktop shutdown.

- **3ds Max 2022** used PID `69920`, main HWND `2706360`, panel HWND `347706`
  and UUID `96433fdd-2f12-4a4e-913e-45cdb55b9deb`. The top-level MAXScript
  start created the floating panel before installing the production
  `MaxMessageTimerAdapter`. All six readiness bits passed and the deferred
  probe ran on the owner thread. DCC-CUA set the window to 690 × 1000 and
  855 × 1100 physical pixels, created a conversation and selected the scene
  starter. Three `3dsmax_scene__get_scene_info` receipts matched the PID and
  full UUID. The result showed `Assistant_3dsMax_2022.max` and one node.
  The first 100 unfiltered search hits omitted the scene tools. The broker
  now queries the selected host's scene Skill before applying the page limit.
- **Houdini 21.0.631** used PID `151460`, main HWND `675494`, tool HWND
  `1330346`, UUID `40cac4bc-1cb6-448e-b397-e93c468b059e`. A clean CPU
  OpenCL environment started successfully without installing a driver or
  changing the user's setup. The fixture startup script could not rely on
  `__file__`. DCC-CUA recovered it in the same editor's Python Shell with
  an explicit path and PID/HIP checks. The initial HWND reported 100 × 30.
  DCC-CUA resized it to 734 × 1024 and 878 × 1100. The bound
  `houdini_scene__get_scene_info` result showed `Assistant_Bound_Scene.hip`
  and one node under `/obj`. The filtered search returned both scene tools.
  A second conversation selected the first via @ and returned the same name
  and count. The service still attached a fresh summary during that replay.
  A subsequent regression test verifies a reference-only turn without a
  reachable scene endpoint. Test processes were closed and the helper retired.
- **Unreal 4.18.3** online test used editor PID `28272`, HWND `23882006`, UUID `c8b49558-7ff7-499b-a2da-c0ed2a5bcc82`. The discovery-enabled launcher exposed the native Unreal Skill and three level-info receipts returned `Untitled_1` with 12 Actors. This superseded the earlier disconnected diagnostic.
- **Unreal 4.18.3 reconnect** used editor PID `146008`, main HWND `1523726`, panel HWND `4079768`, launcher `133516`, sidecar `92796` and UUID `fc46c69a-654b-440b-92f2-38fa722caf6b`. The window stayed open through intermittent ownership samples. A lost grant dropped the previous session. The user must create a new conversation after a fresh grant. DCC-CUA resized the window to 678 × 1080 physical pixels. The first read in the new conversation returned 12 Actors. The next turn selected the Unreal level Skill and used Ctrl+V to attach a synthetic PNG. The model returned `Q47`, `Untitled_1` and 12 Actors. All nine tool receipts across the three requests matched the same registered process and full UUID. A further conversation selected the previous one via @. The + menu exposed local file, image, reference and Skill actions. Opening the native file dialog was verified. Submitting a text file is still pending.
- **UE 4.18 deployment** independently verified the external Python route with a real Gateway, launcher and server process. The native owner test confirmed the server behind the launcher and reclaimed both processes. The updated editor plugin compiled against Build ID `3709383`. This differs from the earlier frozen launcher used for GUI testing.

## Desktop and service lifecycle

The standalone service SHA-256 used in the reconnect run was `2485cd3f87e4b9feae3f27505f68bdfa05b7cd0e18e9e1f94a2115753e5bb28c`. A scoped native session works with the Desktop main window closed. Each grant currently has its own session history. A broker restart invalidates its grants, and interrupted writes are never automatically retried.

The startup handshake accepts a frontend commit that arrives before Tauri setup finishes. A release cold sample (PID `141136`, HWND `2771956`) showed the window at 3.860 seconds. Using the same test profile again (PID `37708`, HWND `279702`) showed it at 5.835 seconds. Both exited normally through the DCC-CUA-driven close dialog and withdrew their descriptor. These measurements record window reveal, not first usable conversation. The following revision creates tray and companion WebViews on demand and isolates WebView profiles. Remeasure before claiming a startup improvement.

## Host capability boundaries

One scoped personal agent is available. The verified read-only paths are Maya session and object inspection, Houdini scene and object-node inspection, 3ds Max scene and node inspection and Unreal level inspection. Blender session and object reads are present in the profile table. The separate editor adapters own DCC actions. Menu visibility does not authorize scene writes. Context handoff to a different application, plan approval, writes and undo need explicit lifecycle contracts and their own acceptance tests.

## Performance and operational follow-up

The 5.5 CEF browser requested 60 Hz. Foreground requestAnimationFrame samples ranged from 59.45 to 60.00 Hz and included a gap near 100 ms. Slate P95 reached 24.16 ms. These signals do not prove 60 displayed frames per second. Capture the foreground host and the distinct panel swap chain, verify process ownership, measure P95/P99 frame intervals and repeat at supported DPI values.

Keep one test editor alive at a time except when a test explicitly requires a pair. Check process inventory after uncertain launches. Retire test windows, their associated services and their isolated registrations. Preserve pre-existing editors and user scenes. Keep images and raw diagnostic artifacts out of the source repository.
