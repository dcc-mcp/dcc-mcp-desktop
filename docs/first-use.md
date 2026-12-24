# First run on DCC Buddy

## Assistant detection

The local desktop inventory checks file metadata off the UI thread. It does not run PATH entries or change PATH, sign-in state, or CLI installations. The CueMesh service owns command resolution, protocol probes and login checks. The pinned service exposes its probe states through `GET /api/v1/runtimes` and saved choices through `GET /api/v1/settings/preferences`. Opening assistant setup reads these endpoints. Only an explicit refresh requests a fresh service probe. The panel stops checking after four follow-up reads. Closing it drops late results.

WorkBuddy Code uses `codebuddy`, `workbuddy-code` or `codebuddy-code` and honors an explicit `WORKBUDDY_CODE_BIN`. A WorkBuddy desktop configuration alone does not establish CLI availability. An installed command with no positive probe stays unverified. An active desktop selection takes priority over the server preference. Without one, setup recommends an admitted local WorkBuddy, then another verified CLI, then a configured service. Only an explicit choice changes the desktop assistant. A Magpie-compatible artifact panel or MCP configuration is independent of a chat-capable profile. Service availability reflects CueMesh admission. No test prompt is sent.

## Optional tooling

VX 0.9.38 advertises Codex, Claude Code, Copilot, Gemini, OpenClaw and OpenCode. It does not advertise WorkBuddy Code or Magpie as standalone managed tools. For a missing command, use the appropriate official installer or an already trusted VX installation. For example, run `vx install codex` explicitly and inspect `vx which codex`. Sign in through the original CLI. Make the command discoverable in the existing CueMesh execution environment, then refresh. A VX-managed command may be outside the service PATH. There is no automatic installation or credential transfer.

The desktop sidecar manifest has no VX entry. A future distribution would need platform-specific release assets and digests from [the pinned VX release](https://github.com/loonghao/vx/releases/tag/v0.9.38), verification before unpacking and an explicit user action. Windows x64 is 11,030,316 bytes compressed (SHA-256 `c1525c11f8ca590e284643413d495f4ec2901ea36d996fb911dafcf05cfe0d33`). macOS arm64 and x64 are 11,265,023 and 12,158,534 bytes. Linux GNU arm64 and x64 are 12,368,684 and 12,708,675 bytes. Bundling a new downloader for all users would incur this cost even on machines with a usable CLI.

## Lessons

Settings → Getting started offers replay and the first-use tips switch. The four-step wizard remembers an unfinished step. Opening settings or an adapter drawer leaves setup resumable. The checklist records a completed reply, an explicitly online DCC and the mounted browser and Magpie surfaces. Only fixed IDs, flags and the current wizard step are added to the existing desktop profile. No conversation or CLI output is stored in progress.

## Visual source

The wizard reuses Desktop and AuroraView components, the shared DCC tokens and the existing overlay occlusion contract. Artwork [29a830a3](https://github.com/dcc-mcp/artwork/tree/29a830a3b32e3745afbcadd706adbb9e85d6ba18) inputs and SHA-256 digests follow.

| File | SHA-256 |
| --- | --- |
| README.md | `8eccf122f4645cc92f6100d7028b0c6386e68a5e1eead85608a1ebe7831e2480` |
| studio/system.json | `61b17ee077983f508677704f4c7c2b9d21bb7b165eb5ef31b9f7512eafbc52d6` |
| studio/ui/README.md | `af7547950ba44119ef2a4a95c30fc68d6cd6df18fae7edb6c9f5711c252827cf` |
| studio/ui/tokens.css | `e7608365c29d3410247bbb59c4cf671ce18bda3542c6b9a8ecee434884bc0649` |
| studio/brand/README.md | `8a04db19a3d92adbe4cfe5d6483110d2ba9fab3a2e081490bf52005d25ca5081` |
