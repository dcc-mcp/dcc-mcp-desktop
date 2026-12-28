# DCC Buddy release candidates

This is an opt-in migration of [Release](../.github/workflows/release.yml).
The current release gate, default Stable client endpoint, nightly schedule,
dry-run mode, downgrade protection and Release Please version PRs stay in place.
A passing simulation does not qualify an installed build. See
[release qualification](RELEASE_QUALIFICATION.md) and
[upgrade and migration](UPGRADE_AND_MIGRATION.md).

## Offline rehearsal

Run from a checkout with the version files and release notes clean.

```sh
vx just check-versions
vx node --test tests/release-candidate.test.mjs tests/release-preview-channel.test.mjs tests/release-promotion.test.mjs tests/release-staging.test.mjs tests/public-updater-feed.test.mjs tests/release-updater-manifest.test.mjs
actionlint .github/workflows/release.yml .github/workflows/release-promotion.yml
```

The fixture uses a disposable directory, deterministic signed samples, simulated
GitHub metadata and independent anonymous byte reads. It exercises N-1, opt-in N,
promotion, stopping rollout and N+1, including lost responses. No GitHub login,
dispatch, real installation, desktop profile, signing credential or live DCC is
used. The prepared-note CLI test reads the checkout's Git identity. The older
`release-promotion.mjs dry-run` command accepts a metadata-only simulation and
cannot authorize publication.

## Team Preview

Only the private team repository designated by
`DCC_BUDDY_PREVIEW_REPOSITORY` (exact owner/repo) can run this path. Its read
access must already be restricted to the team. The public upstream is rejected
even if accidentally configured. In that private repository the release workflow
only accepts manual Preview on main. Supply the merged same-repository PR number
and its full approved head SHA in `preview_pr` and `preview_commit`. Leave
`tag` empty. The workflow checks the PR, effective team approval, exact SHA and
private visibility before building and again before issuing a receipt.

The four private Actions archives and the receipt expire within seven days.
Each archive must have a valid run ID, size, digest and expiry. An anonymous
probe must return 401 or 403 for every archive. Redirects, success, masked 404,
timeouts and absent evidence fail closed. A private repository whose provider
only returns 404 cannot currently certify Preview. Never substitute a public
Actions artifact, nightly, a release attachment or a public mirror. Use isolated
DCC Buddy, CueMesh and WebView profiles for Preview acceptance.

## Beta and Stable

A release owner can opt in later by setting a final version floor in
`DCC_BUDDY_CANDIDATE_FROM` and a dedicated installed-qualification account
login in `DCC_BUDDY_RELEASE_QUALIFIER`. Leave the floor unset to keep the
existing release flow before migration. Before enabling the floor, the release
owner must drain all in-flight legacy Release runs and confirm that no older
workflow ref retains write authority to publish a covered version directly to
Stable. Do not remove or raise the floor to work around a blocked
qualification. The `publish` step also enforces `DCC_BUDDY_CANDIDATE_FROM` as a
defense-in-depth guard so a previously planned legacy run using this workflow
cannot move Stable for a covered version. For a major module set
`DCC_BUDDY_REQUIRE_MANUAL_ACCEPTANCE` to `true` before freezing. The decision
is part of the immutable record. No repository settings are changed by these
scripts.

1. A merged pending Release Please PR on main or a matching canonical
   `vX.Y.Z` tag selects one final-version source commit. At or above the floor,
   manual Stable follows the same Beta path. A manual Beta request also needs
   a pending release PR or the existing tag. An already staged or public
   candidate cannot start a replacement build.
2. The existing build matrix signs Windows x64 NSIS and MSI, macOS Apple
   Silicon and Intel updater archives, and Linux x64 AppImage. Both DMGs,
   the DEB, five signatures, four platform checksum lists and the aggregate
   checklist are required. Windows ARM64 and Linux ARM64 remain unadvertised
   until native dependencies and launch are qualified.
3. Generate both feeds before publication. The tag-specific
   `releases/download/vX.Y.Z/latest-beta.json` is the explicit opt-in URL.
   It carries the channel, tag and source SHA. The same release already
   contains `latest.json` for existing Stable clients. All other fields,
   including localized notes, installer URLs, signatures, schema and any
   bridge hints, agree. The release commit clock makes retries deterministic.
4. Verify both private draft manifests byte for byte. Archive
   `frozen-candidate.json` as `frozen-candidate-<run_attempt>` for 90 days
   before making this same release a public prerelease with
   `make_latest=false`. This records the exact 20 IDs, sizes, SHA-256 values,
   signed updater targets, source and workflow commits, sidecar pins, schema,
   prepared notes digest, acceptance policy and previous Stable pointer.
   The opt-in endpoint is checked anonymously. The release PR remains pending.
5. The independent [promotion workflow](../.github/workflows/release-promotion.yml)
   runs automatically on a trusted completed qualification. It checks the
   successful Release run and pinned freeze, rechecks the exact release
   checkout, verifies installed receipts, downloads every public file without
   credentials, verifies the hashes and signatures, and rechecks the live tag,
   release ID, assets and previous pointer. The only release write changes
   `prerelease` to false and `make_latest` to true. It never uploads or signs.
6. The workflow re-reads the public release and checks the anonymous
   [Stable endpoint](https://github.com/dcc-mcp/dcc-mcp-desktop/releases/latest/download/latest.json)
   against the *frozen* digest and manifest ID. Only then does it retain the
   promotion receipt and transition the Release Please labels.

## Installed qualification handoff

The isolated qualification system must independently install and test the
frozen files and retain the underlying evidence. Its dedicated account is
trusted to attest those observations. Neither release workflow fabricates a
pass or starts a DCC host. No account or receipt producer is provisioned here.
Use a trusted account with tightly restricted access. A callback is a trust
boundary, so never use a general contributor account or relay arbitrary input.

The event is a GitHub `repository_dispatch` of type
`dcc-buddy-installed-candidate` on the default branch. Its `client_payload`
contains the fields below. The [offline test](../tests/release-candidate.test.mjs)
constructs a complete synthetic example in `qualification(record)`.

| Field | Required value |
| --- | --- |
| `run_id`, `run_attempt` | Successful source Release run and attempt that produced the frozen artifact |
| `frozen_sha256` | SHA-256 of the exact JSON file including its trailing newline, independently pinned in the Release summary |
| `from_version` | Previous Stable version used for installed upgrade testing |
| `targetStates` | Map of all four native target triples to `passed` |
| `receipts` | One object per required gate keyed by gate name |

Each receipt carries `gate`, `status` equal to `passed`, `version`,
`source_commit`, `assets_digest`, and all exact, distinct `asset_ids`.
`target_results` and `evidence_sha256` each map the four triples to the result
and the SHA-256 of that gate's retained native evidence respectively. Do not
send raw logs, user profiles, tokens or scene content. Missing, stale, failed,
skipped, canceled, unavailable or unbound results block promotion.

| Gate | Installed evidence |
| --- | --- |
| `clean_install` | Fresh signed installation, launch, exact installed identity |
| `upgrade_and_data_preservation` | Upgrade from the recorded Stable version, migration, backup and preserved data |
| `sidecar_startup_and_health` | Actual pinned sidecar startup and health on every native target |
| `first_conversation_approval_dcc_receipt` | First conversation, approval and observed receipt from a real DCC |
| `cancel_and_reconnect` | Cancellation, reconnect and session continuity |
| `channel_isolation` | Independent profiles and correct update feeds |
| `manual_module_acceptance` | Only when frozen policy requires it. Separate isolated acceptance including `isolated=true` and a named `reviewer` |

## Interruptions and rollback

- Resume an interrupted private upload by rerunning the failed job with the
  original platform artifacts. Conflicting bytes or missing prerequisites
  block the run. If GitHub already accepted the Beta prerelease publication
  before the job exited, rerunning `publish` reconciles that exact public
  prerelease without issuing another PATCH or replacing assets. Never delete or
  repair an uploaded candidate to make it pass.
- A failed qualification leaves the prerelease available only by opt-in. If
  the release write response was lost, inspect the live pointer. Reprocessing
  the exact qualification reconciles a matching promoted release without
  issuing a second PATCH. If an authorized rollback or newer release moved
  Stable before that retry, the retry leaves the new pointer untouched and
  records `promotion_state: "publication_unconfirmed_pointer_moved"` with
  `anonymous_readback_verified: false` so receipt archival and label transition
  can complete without certifying an unobserved readback. An ambiguous or stale
  anonymous readback for the same release ID fails the job and leaves labels
  pending. Never re-upload to fix propagation.
- The receipt retains the previous release and manifest IDs, versioned URL
  and digest. Archive evidence beyond Actions retention under the team's
  release-record policy. Halt further offers under the
  [feed rollback procedure](RELEASE_QUALIFICATION.md#feed-rollback).
  Keep newer installations in place, respect schema floors and pending
  migration guards, and prefer a higher-version fix. Older clients may still
  block newer data. Never force a downgrade or restore over newer state.
