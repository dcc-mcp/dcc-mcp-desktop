# Desktop UX gate (offline draft)

This folder defines the first ten Desktop interaction contracts and the hard/soft UX rubric.
It is intentionally **offline-only** and is not wired into CI or release gates yet.

## Manifest shape

A future StageCut export should provide a JSON manifest with `flow_id`, `platform`, `app_version`,
`steps`, `keyframes`, and `observations`. The offline checker will validate the contract and report
`pass`, `fail`, `review`, or `blocked`; it will not modify source code or claim a PC8 run that did
not produce evidence.

## Proposed command

```powershell
pwsh -File scripts/ux-gate.ps1 -Manifest .\artifacts\stagecut\run.json
```

Until StageCut emits the manifest schema, the script only validates presence and required fields.
Visual comparison and soft UX review remain separate reports.

## Sidebar contract

`ux-flows/sidebar-contract.yaml` defines the session-sidebar information architecture: filters,
priority/unread semantics, state icons, mark-all-read behavior, spacing/type tokens, and narrow
layout rules. It is a design contract only; it does not change product logic or create a release gate.

## Provider management contract

`ux-flows/provider-management.yaml` uses the Magpie supplier/Agent management page as a visual
reference. The full management surface owns authorization, updates, details, and defaults; the
chat quick selector is intentionally a smaller per-turn control and must link back for configuration.

## Agent/component lifecycle contract

`ux-flows/component-lifecycle.yaml` defines install and update states for CueMesh, DCC-CUA, Agent
Buddy, Core, and DCC plugins. It is a UX contract: progress, redacted logs, cancellation, retries,
compatibility, checksum/provenance, restart, confirmation, and rollback must be visible and truthful.

## Model binding contract

`ux-flows/model-binding.yaml` defines Orca-style binding precedence: session override, Agent binding,
then global default. The quick selector is per-session; persistent provider/default changes belong to
management surfaces. Restore must read back the effective binding and preserve drafts on incompatibility.

## Orchestration contract

`ux-flows/orchestration-contract.yaml` uses an Orca-style split between orchestrator, worker, and
reviewer roles. It requires visible task/worktree/PR/artifact receipts, bounded concurrency, explicit
aggregation, retry/cancel states, and truthful worktree cleanup.

## Voice and execution contract

`ux-flows/voice-execution-contract.yaml` defines the user-visible lifecycle from message and intent
through target selection, task admission, safe progress, result, and classified failure. Voice calls
and sidebar sessions must share identity, while transport uncertainty must remain explicit and
recoverable without exposing hidden reasoning.
