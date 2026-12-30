# DCC Buddy in-app navigation for dcc-cua

The existing opt-in Windows named-pipe route supports the six settings pages.
It also accepts the `assistant/workbench` target as a semantic launch target.

## Workbench target

The request uses the existing v1 ticket, token, PID, HWND and revision checks:

```json
{
  "v": 1,
  "id": "<uuid>",
  "pid": 1234,
  "hwnd": 5678,
  "token": "<64 hex characters>",
  "op": "navigate",
  "tab": "assistant/workbench",
  "revision": "<observed revision>"
}
```

For this target Desktop first reuses `show_main_window`, which restores a hidden
or minimized main window and focuses it through the existing native path. It does
not create a DCC-CUA task and does not synthesize mouse input. The main WebView
then switches from settings to the workbench when needed. The reply is withheld
until the frontend has committed `workbench-ready`, and it reports
`active: "assistant/workbench"` with a new revision.

The settings destinations and their revision rules remain unchanged. A stale,
foreign or malformed request is rejected before any navigation. A missing
frontend readiness reply expires the existing ticket timeout and must be
re-observed before another request.
