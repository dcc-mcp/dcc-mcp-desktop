DCC Buddy Windows Preview

Extract this entire folder and open Launch DCC Buddy.vbs.
The preview requires Windows x64 with WebView2. Chat requires a supported local
Agent runtime, such as Claude Code, CodeBuddy or Codex, installed and signed in.
New preview profiles enable CueMesh's subagent delegation for these local
runtimes. Existing user manifests are not overwritten. Before migrating a
recognized app-owned legacy file, the launcher copies it under
CueMesh\manifest-backups. When no delegation profile exists, the launcher adds a
separate DCC parallel Agent profile. Select it to use delegation or set it as
your main Agent. A subagent has its own session; its runtime must be installed
and signed in. Child sessions in this preview do not inherit a selected DCC
instance. Agent tool approvals still apply.
The CodeBuddy template starts codebuddy --acp. The WorkBuddy Agent uses a
separate CueMesh-managed local HTTP ACP runtime on supported Windows installs.
Open its Agent settings, start the runtime, and complete the provider's login.
An initialized runtime is not proof of login: CueMesh verifies session creation
after authorization. Its isolated account profile is discarded on gateway exit.
The current provider contract does not supply a browser URL for an embedded
login. WorkBuddy Enterprise uses a
separate remote ACP template. Select WorkBuddy Enterprise, open Agent settings,
and enter the existing public Agent URL, existing session ID and user access
token. These credentials remain in the local gateway process and must be
entered again after it restarts. They are not written to the template.
The Agent URL must be the public WorkBuddy Agent endpoint. The app does not
create cloud sessions or tokens. Alternatively, set
CUEMESH_WORKBUDDY_ENTERPRISE_URL, CUEMESH_WORKBUDDY_ENTERPRISE_SESSION and
CUEMESH_WORKBUDDY_ENTERPRISE_TOKEN in the launcher process environment.
All local chats for this Agent share that one remote session. This connection
supports text only; model selection, attachments and local DCC access are not
available. Authentication is checked when you send a message.
WorkBuddy Local Assistant is a separate connector: register a third-party
application with WorkBuddy, then configure and authorize it in Agent settings.
Its secret and authorization remain in memory and must be entered again after
the gateway restarts. A submission receipt does not confirm a response; account
history is separate and cannot be attributed to an individual request. WorkBuddy
chooses the destination device. Model selection and remote cancellation are not
available for this connector.
WorkBuddy Cloud Task connects to an existing WorkBuddy Open Platform task. It
does not create tasks. Select WorkBuddy Cloud Task and enter the task ID and
management OAuth token in Agent settings. The token only needs task read scope;
the settings are kept in the current private gateway process and must be entered
again after it restarts. Alternatively set CUEMESH_WORKBUDDY_CLOUD_TASK_ID and
CUEMESH_WORKBUDDY_CLOUD_TOKEN in the launcher environment before starting the
preview. The task ID and token are not copied into the manifest or reports. The
launcher passes cloud environment variables only to the private CueMesh gateway,
removes them immediately after that process starts, and does not give them to
Desktop.
See https://open.workbuddy.cn/docs/openapi for WorkBuddy's task and OAuth API.

A cloud task is bound to the first CueMesh session that uses it. That CueMesh
session can continue after the gateway or Desktop restarts; other sessions cannot
reuse the same task.
An expired management OAuth token must be replaced in Agent settings, or in the
launcher environment followed by a preview restart. If a trusted deployment
returns an ACP connection from a delegated HTTPS host, enter that exact hostname
in Agent settings or set CUEMESH_WORKBUDDY_CLOUD_DELEGATED_ACP_HOST for an
environment-based connection. The management origin stays fixed. Configuration only
shows that the expected environment variables exist: WorkBuddy login and the
remote connection remain unknown until the first permitted send is attempted.
This provider supports text turns for the configured existing task and does not
bind local DCC access. Automatic retry is disabled; only the ACP connection may
be refreshed before a prompt is sent.
CodeBuddy and Codex can inspect a selected DCC instance and propose supported
Maya or Blender plans. A plan runs only after explicit approval; completed steps
are not rolled back if a later step fails. Nuke Dot and NoOp plans are
experimental and have only been tested against a simulated Nuke instance.
Codex and Claude can accept reference images with a vision-capable model.
Image support for other local ACP runtimes is not yet confirmed.

To connect Monica, set CUEMESH_MONICA_URL and CUEMESH_MONICA_AGENT_ID in the
launcher environment. Set CUEMESH_MONICA_TOKEN and CUEMESH_MONICA_WORKSPACE if
required by the service. The deployed Monica streaming format must match the
CueMesh contract.

The launcher opens a private CueMesh gateway on loopback and starts Desktop.
Only one portable preview runs at a time per Windows session, including when
you select another data directory. A second launch leaves that preview and
the installed DCC Buddy client alone. Each preview gets a temporary WebView2
profile. Use Quit in the tray and allow up to 15 seconds for profile cleanup
before restarting. Ending the launcher also ends its Desktop, WebView2 and
private gateway processes, but a forced exit can leave temporary files.
The launcher never deletes old profiles based only on their directory names.
If Windows cannot bind the child processes to the launcher, startup stops.
CueMesh conversations and Agent settings persist in the preview's local
app-data directory across launches. Your existing CueMesh service is separate.
The launcher checks the profile before preparing manifests or starting CueMesh.
The portable database is CueMesh\cue.db beneath the preview data directory.
To inspect a separate recovery copy, run start-preview.ps1 -DataDirectory
with the copied root in an isolated account. Keep the original profile intact.
Earlier previews kept handoffs under the desktop home in context\handoffs-v1.sqlite3.
Keep both copies and compare handoff IDs before recovering older work. Never
replace a newer handoff database with the older copy.

This is a portable local preview. The build manifest records each executable's
SHA-256 and the bundled CueMesh version. Public Stable/Nightly installer updates
are disabled for this preview; obtain a new verified portable archive from your
preview distribution and quit the current preview before replacing it.
