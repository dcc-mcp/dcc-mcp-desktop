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
