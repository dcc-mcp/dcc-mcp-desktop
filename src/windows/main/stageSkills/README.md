# New Chat skill shortcuts

`HomePreferencesDialog` edits the shortcuts. `HomeActions` keeps the shared
`FocusShortcuts`, uses Agent UI for variable skill pills and appends skill cards to
the existing Ideas gallery. Both are mounted by the Desktop workbench.

## Data and matching

- `registeredSkills(store.skills, instanceSkills, guidance)` reads Desktop's existing `SkillStub[]` from
  `listInstalledSkills` or `listProgressiveSkills`. The bridge reports
  `~/.agents/skills` and the native scanner reports `agents`, `codex` or `claude`.
  The ID is the directory name. Pins accept kebab-case IDs up to 64 characters.
  Built-in placeholders are excluded. The path is never opened by this component.
- `skillStatus(row, scope)` reports `available` for a local draft chip,
  `discovered` for an unverified source or tool, and `disabled` for explicit
  denial, duplicate IDs, a missing/disabled agent or a host mismatch.
  `has_tools_yaml`, a declared `metadata["dcc-mcp"].tools` sidecar and
  instance-only skills all require a verified catalog. The workbench's
  prefilled `loadedSkills` is ignored.
- `enabledAgent` requires a valid roster ID, no explicit `enabled: false`,
  `available: false` or `can_chat: false`, and no `available_pending`. Missing
  optional flags remain compatible. Home matches the active thread's exact
  agent. Agent guidance requires the additional catalog checks below.
- Both scanners currently omit agent permissions, production phase and DCC
  metadata. If supplied, `metadata["dcc-mcp"].dcc` restricts the host and
  `enabled`, `disabled`, `available` and `status` may further restrict visibility.
  Names, search tags, categories and prose never infer compatibility.
  A user pin scopes presentation of a local prompt. It grants no DCC capability.
- `recommendSkills(pins, catalog, scope, phase, visible)` returns exact agent, host and
  phase matches plus other eligible phases for the selector. The dock supplies its host.
  Desktop uses the composer's exact
  instance selection, then the sidebar binding, then `desktop` when unbound.
  A catalog label alone, conflicting targets and stale bindings yield no pins.

## Agent shortcuts

`GET /api/v1/agents/{id}/skills` uses the current authenticated CueMesh origin.
The response must have the same `agent_id`, `skills.status: "supported"` and a
`prompt_guidance` array. Only unique `skills.items` IDs listed in that array with
`source: "declared"`, `enabled: true` and `drift: false` qualify. `invocable` grants
no shortcut action. Names and descriptions are bounded, plain display text.

Only `home_shortcuts` entries with exactly `skillId`, `host`, `phase` and `group`
can place an automatic recommendation. No field means no automatic placements.
A personal pin wins for the same agent, host, phase and skill ID, even when
its group is hidden. Automatic placements are never saved as personal pins.
The preset adapter reports absent registrations as `missing` to allow deferred
references. Missing skills are never recommended.

## Account and instance APIs

`homeSkillApi` uses the active CueMesh connection. The account comes from
`GET /api/v1/accounts/me`. Mount and focus read `GET /api/v1/settings/preferences`.
An absent `assistant_home` keeps the local `dcc-buddy.home.v1` behavior. An
explicit null starts empty. Synced values stay in memory and never inherit
or upload the legacy record. Only an explicit edit sends the following PATCH
with the strong `If-Match` value from the preceding response.

```json
{
  "assistant_home": {
    "skillPhase": "modeling",
    "skillPins": [
      { "skillId": "mesh-review", "agentId": "art", "host": "maya", "phase": "modeling", "group": "gallery" }
    ]
  }
}
```

`readPins` retains up to 32 unique ID tuples. Groups are `shortcuts` and
`gallery`. Remove deletes one tuple and Reset restores the original defaults.
Missing registrations stay removable. No file contents, drafts, session IDs or
capability decisions are persisted. `saveHomePreferences(patch, syncOwner)`
rejects a stale owner. Writes are serialized. A 409 or 412 reloads the
current account without replaying edits over another device's changes.

For an explicitly selected UUID, the client verifies the unique allowed
app and host PID in `GET /api/v1/dcc/instances` before and after reading
`GET /api/v1/dcc/instances/{id}/skills`. Linked panels additionally use
`linkedDcc` and `panelInstances`. Only an exact `instance_id` and a row with
`status: "loaded"`, `loaded: true` and `available: true` qualify. A catalog
can contribute IDs absent from local files. Clicking revalidates the catalog.

Clicking rechecks the live agent, current draft, phase, host and registration.
Guidance clicks reread the agent catalog and call `togglePendingSkill(id, 'guidance')`.
Verified DCC clicks call `togglePendingSkill(id, 'instance')`. Neither reads a
same-named local file. Ordinary local selections keep `togglePendingSkill(id)`.
`setComposerText` adds the fixed, editable suggestion, never catalog text.
The `$` button opens the existing composer search by appending its trigger.
No shortcut sends a message, creates a session, activates a DCC tool or changes
the selected agent or target.
