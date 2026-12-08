# Personal conversation views

The selector in the personal chat header changes presentation, not agent behavior. **Simple** is the default: the existing conversation and composer remain on screen, with one reduced-motion-aware waiting/receiving indicator only while a turn is streaming. No idle animation or unverified “online” status is needed. **Coding** adds a timeline of confirmed public activity when the run actually supplies it. In either mode the same rich answer (including code, images, video and report links), error surface, actions and draft belong to the same session/run. Changing the selector does not retry, approve, cancel, create an agent or send a prompt. A stopped/finished operation without an explicit terminal receipt is labeled *No completion reported*, not *Completed*.

The setting is local to the current browser/WebView origin: `dcc-assistant:conversation-mode:v1` stores `simple` or `coding`. If the key is absent, an explicitly saved Desktop `reasoningDisplayMode` of `steps_only` or `expanded` maps to Coding, `minimal` to Simple. A clean install does not write a synthetic preference. The old settings selector is gone; model effort, skin and permission controls are independent. Desktop and a Maya-hosted origin need not share storage. The Desktop renderer’s `?surface=auroraview&dccHost=maya` route is not proof that a separate Maya plugin already embeds this build.

## What Coding can show

- A provider options receipt or tool lifecycle event must match the current run ID. Uncorrelated session events, private reasoning deltas, unstructured tracing, context assembly, provider diagnostic details and tool titles/arguments are not progress rows. Unknown provider names are not echoed. This contract does **not** expose public per-provider reasoning prose; no plausible-sounding summary is invented.
- A validated AuroraView tool/command/diff envelope may contribute its kind and status, a known executable name and numeric exit code, or counts of added/removed diff lines. Raw command lines, paths, patches, output, credentials and provider notes do not enter this presentation. Invalid, oversized or not-yet-closed *reserved* activity fences are not echoed as fallback JSON. Ordinary answer code, Markdown and interactive choices are not these envelopes. Known legacy private-channel wrappers outside code are suppressed before rendering, copying, quoting or opening the reply as a report.
- Personal run history uses a bounded cache of the projected rows. The renderer does not read or rewrite the old raw trace cache. Updating the application is not a purge of older user data. Errors are shown with a localized category instead of exposing arbitrary provider exception bodies. These are display decisions, **not** replacements for server-side data isolation, permission enforcement or secret management.

## Navigation and scope

| Surface | Primary ownership |
| --- | --- |
| Desktop Home | Rail owns memory navigation; the chat header keeps the known usage count, the profile entry, mode selector and openers for closed workstation/artifact panes. Open panels own their dismissal. The titlebar workspace picker and composer attachment picker still have different jobs. |
| Mobile HTTP | One rail-view state drives the tabs. The mobile shell owns profile/navigation; the conversation does not duplicate the avatar or offer unmounted desktop drawers. Workstation and Artifacts are dedicated pages, independent of desktop collapse state. |
| Desktop-rendered AuroraView dock | The compact shell owns navigation. The conversation has no inert desktop workstation/artifact toggles. Host-owned native actions and any separately distributed plugin remain separate acceptance targets. |

The composer adapts to the **actual pane width**, including a narrow desktop split: its attachment/model/effort/appearance pickers and action buttons can occupy separate rows. Popovers remain inside the pane and scroll on short screens. The image Zoom action opens the same modal dialog on desktop and mobile; Close or Escape returns focus to its opener. The browser fixture verifies these interactions by clicking visible elements normally, not by forcing event dispatch.

The Stop control remains available for an identified active run even with a nonempty draft and alongside parallel send/steer actions. During an optimistic start it is disabled until a run ID exists. The existing approval-policy control and any supported choice cards are independent of the display preference. There is no new personal-run approval/retry API: this view neither simulates a provider acknowledgement nor presents a fake retry action.

For reproducible desktop/mobile fixture-based browser verification and the scope of the tested controls, see [the browser test](../tests/personal-modes-browser/README.md). A browser fixture is not a native WebView2/Maya run or an end-to-end provider/authorization test.
