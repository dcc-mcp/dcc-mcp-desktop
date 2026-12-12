# DCC Buddy 0.1.1 integration checks

Use the [host SDK source lock](https://github.com/dcc-mcp/dcc-assistant-host/commit/4be9ac7cd38f92dfd3ce43a786c45f9fb77969ed) to build the editor package. The [shared web source](https://github.com/dcc-mcp/dcc-assistant/commit/73429b9cdfff7d90fe6f62c9f792bf4c0c8d7d01) produces `dcc-assistant-web-0.1.1.zip` with SHA-256 `1bf9693a9fd971499b52313561ef4fd1358c7122b7d63d7e6197fe7e024b7a2f`. The initial Maya replay used SDK `6e4981c`. The newer lock includes the Houdini dispatcher verified below.

## Model choice

For local native sessions, select a model in the **dcc-main** CueMesh agent profile. The editor broker reads only the saved model ID from the local profile at session creation and checks it against the private runtime catalog. Session content, credentials, arbitrary CLI flags, desktop plug-ins and tool grants are never inherited from the profile. The active session keeps its model through retries. Start a new conversation to pick up changes. A missing profile leaves the provider default in effect. An unsupported saved selection must be corrected in the owning profile.

The Desktop composer remembers validated model, effort and tier choices per endpoint, account, runtime, agent and session. Session ACP options, when returned, take precedence over a cached session value. Token-bearing profiles require a resolved account ID. A private editor session uses the model portion only. Effort and tier remain Desktop preferences.

## Windows verification on 2026-12-12

The fixtures used two distinct Maya processes, separate Core launch UUIDs, one loopback Gateway and a shared Desktop broker. DCC-CUA 1.27.0 bound each interaction to an exact process and window. Both editors used the standard installed Maya launcher. The Qt adapter supplied the child WebView. The screens were at 200% scaling.

| Check | Observation |
| --- | --- |
| Desktop preview | The pinned frontend created a conversation and read the Maya 2022 fixture. Three tool dispatches matched the registered identity. |
| Narrow panels | Both panels were connected. Visible captured widths were 678 and 722 physical pixels. Expanding the second to 1,208 pixels preserved its conversation and handoff result. |
| Focus switch | The foreground moved from the sending panel to Maya 2024 about 923 ms after submission. The next object and session reads both carried the original Maya 2022 host PID and full UUID. A second foreground observation still identified Maya 2024. |
| Explicit mention | The outgoing note contained a code and no scene name or count. The target received a reference without automatically running its model. After the target explicitly referenced the handoff, the response distinguished the source snapshot from a live local read. Both initial fixture scenes had five transforms. |
| Image input | The Maya 2022 panel accepted a synthetic clipboard image, and the model recognized the blue triangle on white. Maya 2024 keyboard routing needs a separate check. |
| Clipboard isolation | In a second, empty Maya 2022 scene the focused composer displayed a 3,816-byte image thumbnail after Ctrl+V. The fixture's transform monitor stayed at four default cameras with no SVG mesh, including after a separate provider read. Two earlier input receipts without thumbnails were inconclusive. |
| Text input | DCC-CUA verified the native picker identity, visible filter, exact path and attached file name. The reply included the code from the text attachment and the bound scene name. |
| Restart | The previous Desktop released its listener. A new Desktop using the same isolated CueMesh home returned the same model ID and unchanged profile revision. The editor reconnected with no old grants. Two provider tests in separate processes checked the model reported by usage, scene name and actual tool result. |
| Distribution | The online and offline Desktop kits matched byte for byte. Install, repeat install, doctor, upgrade to standalone, bidirectional rollback and uninstall passed in a clean directory with Unicode and spaces. |

### Isolated fixture identities

| Fixture | Host PID | Main or panel HWND | Core instance |
| --- | ---: | --- | --- |
| Desktop preview | 141572 | Preview 5119026 | Read from Maya PID 146468 |
| Maya 2022 A | 140460 | Panel 5512278 | `d48ecbec-7e0e-4457-b3a5-9a2c63b09909` |
| Maya 2024 B | 65312 | Main 17569126, panel 524850 | `a10cdd83-4ccc-4634-b4bf-45c86c3f8a6c` |
| Maya 2022 clipboard probe | 49464 | Main 1590106, panel 1573852 | `f85306cf-30be-45b2-9012-d890d635b863` |
| Houdini 21.0.631 | 109824 | Main 2713894, panel 7346532 | `3d72552d-d60f-48f1-8de0-aac3999c0174` |

The first A file read later reported eight transforms, including an SVG mesh.
The initial count was five. The file on disk was unchanged and the intervening
Gateway calls were read-only. The source of that difference is unresolved.
The additional probe used a blank fixture, a scoped, foreground input lease and
a transform observer on the Maya thread. The separate provider run read
`Assistant_Paste_Probe.ma` and confirmed the saved `hy-eval/hy4-flash` model
from actual usage. The probe editor and sidecar exited and the registration
was withdrawn. The positive result covers only the focused composer.

### Houdini 21.0.631

The original dispatcher called a missing blocking API from an owner callback.
The [reviewed adapter](https://github.com/try-auroraview/auroraview-houdini/commit/6335841f42e8e28baf43e1a5aebf0768c4b53680)
ran the owner callback inline and marshalled a worker call from thread 9232 to
thread 90100. In this test the corrected adapter wheel was loaded in the
existing isolated editor after registration. No new editor or service was
needed to load the fix. The process used Python 3.11.7, PySide6, Core 0.22.5,
the Houdini 0.45.1 adapter and AuroraView 0.5.17 with the Qt embedding fix.

DCC-CUA created a conversation in the connected panel and chose **检查当前 HIP**.
The response showed `Assistant_Bound_Scene.hip`, one node under `/obj` and
request ID `4cebcd0d-e7c8-47aa-bd3b-d4c7212d1cfb`. All three new
`houdini_scene__get_scene_info` dispatches matched the table above. The
response and request ID survived a resize from 1,114 to 668 physical pixels
at 192 DPI. The initial view was 724 pixels wide. The narrow **+** menu
exposed text files, images, paste guidance and a skill chooser. The reference
action was disabled with no eligible peer. The test editor exited and its
registration disappeared. The original editor stayed open.

### How to interpret receipts

A logical `receipt` is a CueMesh tool event for a session and run. A `gatewayReceipt` is a verified dispatch in `gateway:<instance UUID>`, keyed by its own request UUID. These counts may differ. The latter includes the registered host PID, instance UUID and allowed tool slug. Do not assign a session solely on timing. Only use explicit request correlation when present.

The first handoff replay observed two logical calls and three underlying reads. Separate persisted gateway receipts were then added and checked against a later live run. A read-only Gateway trace does not establish that a host shortcut could not change a scene. Keep shortcut tests in an isolated scene, record the node count before and after each action and do not save the fixture.

The [older host matrix](embedded-assistant-host-acceptance.md) covers a different release. This replay does not prove sustained display FPS or every other editor's 0.1.1 behavior.
