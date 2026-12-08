# Write release highlights

Write for someone deciding whether to update: what changed in their work, or which problem was fixed? Use short paragraphs, bullets and inline code. The technical changelog remains separate. The [0.1.3 notes](./0.1.3/) describe changes already shipped in that release; adding this example does **not** change the published 0.1.3 release or its assets.

## Prepare a release PR

1. Use the **exact version that will ship** (typically the version in the release-please PR). Include the notes in the tagged commit, not a follow-up after publishing. Never edit an old version to announce a new one.
2. From the repository root, scaffold only the languages you will write. For example, for a future `0.2.0`:

   ```sh
   vx node scripts/ci/release-notes.mjs scaffold 0.2.0 en-US zh-CN ja-JP
   ```

   Or copy [TEMPLATE.md](./TEMPLATE.md) into `release-notes/0.2.0/en-US.md`. The scaffold defaults to `en-US` and never overwrites files. Replace the entire template comment. Add translations under `zh-CN.md` and `ja-JP.md` when ready, with the same facts as the English version. Delete missing translations; do not publish blank files or English text under another language's name. Each Markdown file must be valid UTF-8 and at most 16 KiB **including whitespace**. The version directory accepts only those three filenames, not symlinks or subdirectories.
3. Preview and validate without building, signing or contacting GitHub:

   ```sh
   vx node scripts/ci/release-notes.mjs preview 0.2.0
   vx node --test tests/release-notes.test.mjs tests/release-updater-manifest.test.mjs
   ```

   `preview` writes the exact notes fields as JSON and reports invalid authoring as an error. To preview the GitHub body, redirect that JSON to `notes.json` and run `vx node scripts/ci/release-notes.mjs github-body notes.json technical-notes.md` with a local Markdown file of technical notes (it can be empty). Preview never changes a release, tag or installer.

## What ships

- The legacy `notes` string is the English file, else the **exact version** section of `CHANGELOG.md` (bounded to 16 KiB), else `""`. No other release's text or synthetic headline is substituted. The optional `notes_i18n` object contains **only actually authored** `en-US`, `zh-CN`, or `ja-JP` entries. For example, if Japanese isn't translated, the app can use `notes`; old clients can ignore `notes_i18n`. A legacy release with no authored files still builds.
- Stable uses `latest.json` and the version of its tag. Nightly uses `latest-nightly.json` and asset URLs under the rolling `nightly` tag, but reports the actual package version compiled into those installers. Its authored notes belong to that package version, not to an invented nightly version. A refreshed nightly with an unchanged package version is **not** a newer in-app update.
- The publish job verifies uploaded assets, then puts the authored summaries above the existing release-please or manually edited technical body. New empty releases get GitHub's generated technical notes. Re-runs replace only the marked highlights section rather than repeating it. Absent authored files, the existing technical body stands on its own. Do not reuse the reserved `dcc-buddy:release-highlights` HTML comments in your notes.
- No extra endpoint or release-page request is needed by the app. These fields are informational: platform URLs, updater signatures, and the install verification path are unchanged.
