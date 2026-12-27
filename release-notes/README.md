# Write and publish release notes

**English** · [简体中文](README.zh-CN.md) · [日本語](README.ja-JP.md)

Release notes answer two questions before a user installs an update: **what will change for me, and do I need to do anything?** Write Markdown once for each language you can review. Those files feed the Desktop update banner, Settings, and the GitHub Release. The [technical changelog](../CHANGELOG.md) remains the detailed engineering record.

## 1 · Write the notes for the version that will ship

From the repository root, create only the translations you intend to write. Here `0.2.0` is an example, not a release announcement:

```sh
vx node scripts/ci/release-notes.mjs scaffold 0.2.0 en-US zh-CN ja-JP
```

| File for this version | What to write |
| --- | --- |
| `release-notes/0.2.0/en-US.md` | English highlights; also the default for clients without locale support. |
| `release-notes/0.2.0/zh-CN.md` | Simplified Chinese. Describe the same changes; do not copy English into this file. |
| `release-notes/0.2.0/ja-JP.md` | Japanese. If the translation is not ready, **omit the file**, rather than publishing a placeholder. |

Start with the outcome, then add detail. Compare the [English](0.1.3/en-US.md), [Chinese](0.1.3/zh-CN.md), and [Japanese](0.1.3/ja-JP.md) examples of the same shipped change. They illustrate the format; adding them to source does **not** replace an already published release. The [template](TEMPLATE.md) will not overwrite existing notes. Replace its entire comment before submitting.

## 2 · Preview what users will see

After installing the repository's locked dependencies (`vx just install`), generate an offline HTML proof using the **same Markdown component as the Desktop updater**:

```sh
vx node scripts/preview-release-notes.mjs 0.2.0 --output ./release-preview.html
```

Use a new `.html` filename in an existing directory outside `release-notes/`. Open the output locally; it isn't an installer and it doesn't publish anything. To inspect the exact text fields without UI dependencies, run `vx node scripts/ci/release-notes.mjs preview 0.2.0`. Don't commit generated preview files.

| Use | Desktop behavior |
| --- | --- |
| Headings, paragraphs, nested lists, emphasis | Preserve the structure; keep your first sentence useful on its own in a collapsed banner. |
| Tables | Good for small comparisons. Use short column names and check the narrow view. |
| Blockquotes, fenced code and inline code | Useful for a migration note or a literal identifier. Code is **displayed**, never run. |
| Task lists, links and images | Task marks are read-only. Link labels and image alternatives are text in the updater. GitHub may make links clickable. Do not rely on remote media to explain a change. |

> **Keep the update self-contained.** Prefer a short paragraph and a few bullets over an exhaustive commit log. No raw HTML widgets, scripts, forms or embeds. Each authored file must be valid UTF-8, non-empty and no more than 16 KiB on disk; avoid documents longer than the reader's 256-line display limit.

## 3 · Let the release workflow deliver it

| Stage | Input → result | What it prevents |
| --- | --- | --- |
| **Prepare** | The release checkout's exact version, commit and channel → one notes snapshot containing only authored locales plus default `notes`. | Mixing text from `main`, a later tag, or an unfinished translation. |
| **Package** | That snapshot and the signed platform artifacts → `latest.json` (Stable) or `latest-nightly.json` (Nightly). | Independent translation uploads getting out of step with installers. |
| **Verify and publish** | Compare prepared notes with the generated manifest and read back the uploaded draft asset before promotion. The same highlights are added to the GitHub Release without replacing the technical history. | Missing, stale or different content being promoted unnoticed. |
| **Read** | The updater checks its usual channel **once**. New clients select from `notes_i18n`; older clients read `notes`. | Extra per-language downloads; changing display language never triggers an install or a new check. |

Stable uses the exact release tag. `nightly` is a rolling **address**, not a version number: the manifest reports the actual package version; rebuilding the same version doesn't manufacture a newer update. A missing translation falls back to the available English notes and then to the **exact** version's changelog, if present. If none exists, the UI reports that there are no release notes. It never borrows another version's text. For GitHub Release-body previews, `github-body <manifest.json> <technical-notes.md>` is available via `scripts/ci/release-notes.mjs`.

For release engineering: `vx node scripts/ci/prepared-release-notes.mjs validate` checks all authored version directories. Use `prepare stable v0.2.0 prepared.json` with the same script **only in the matching clean release checkout**, not in an uncommitted translation PR. The workflow records the notes artifact ID, SHA-256 and source commit before platform builds; those internal details are not extra downloads for users. A failed readback blocks this workflow’s final publish step. It does not unpublish releases that were already public.

### Retry a private stable release

Release Please manages version PRs. Once a version PR merges, the workflow builds its merge commit and stages a private release only after all four builds, five signed updater targets and installer checksums pass. The same release ID becomes public after the uploaded assets and manifest pass readback. Until then the previous public release stays current.

Retry the failed jobs while their artifacts are available. For a cancelled run or expired artifacts, dispatch **Release** from `main` with channel `stable` and the original version tag. The pending version PR identifies its commit even before a Git tag exists. A standalone tag uses the tagged commit. Retry a failed label update on its own. A public stable release cannot be replaced by this workflow. Investigate an already public incomplete release separately.

If GitHub accepted the promotion but the `publish` job lost its response or was cancelled, the public release may exist while the version PR is still `autorelease: pending`. Rerun **Release** from `main`, a tag push, or a stable dispatch for that version: the plan detects a public stable release whose identity matches the pending PR commit (non-draft, non-prerelease, exact `target_commitish` and Git tag). The **Reconcile an accepted stable promotion** job then re-downloads the public assets, verifies their signatures, checksum set, digests and downloaded bytes against the verified manifest, and completes the label transition without republishing or modifying the release. An incomplete or mismatched public release fails verification instead of being labelled; such a release needs separate investigation.

### After publication: verify the feed users actually receive

The terminal **Check the public Desktop update channel (read only)** job requests the same Stable/Nightly URL as Desktop, anonymously over HTTPS. Its expected SHA-256 comes from the independently verified release asset **before promotion**, not from the endpoint under test. The job summary records the version, digest, locales and platform count. This reads only the manifest, not an installer. For a manual check:

```sh
vx node scripts/ci/check-public-updater-feed.mjs stable 0.2.0 <verified-manifest-sha256>
```

If the channel points elsewhere (cache propagation, a non-latest maintenance release, or a superseded Nightly), the job cannot certify this version as the current feed. Confirm the intended target first and rerun only this read-only job when appropriate. Do not republish, move a tag or change the expected hash to get a green check. A failure is an alert after publication, not an automatic rollback.

### Before the tag

- [ ] Notes and translations are in the release commit, not a follow-up commit.
- [ ] Version, user impact and any action required agree across languages.
- [ ] The HTML preview reads well in a narrow window. Missing languages are explicitly identified as fallback.
- [ ] The prepared notes, manifest and verified uploaded release asset agree. Do not fix a stale published asset by editing local JSON or weakening installer signature checks.
