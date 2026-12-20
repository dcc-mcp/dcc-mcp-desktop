# Offline Magpie file inspection

This optional check operates on local files only. It does not download, run,
package or publish a program. No release workflow, Tauri resource, runtime or
permission depends on it.

The [policy](../config/magpie-windows.json) pins the Windows x64 CLI from
[yetone/magpie-releases](https://github.com/yetone/magpie-releases/releases/tag/v0.1.6829).
Cross-check the [Scoop record](https://github.com/yetone/magpie-releases/blob/2f4f650b5bfebb1e9178f2c589f6a397a0f3516f/bucket/magpie.json)
and [WinGet record](https://github.com/yetone/magpie-releases/blob/2f4f650b5bfebb1e9178f2c589f6a397a0f3516f/winget/yetone.Magpie.CLI/yetone.Magpie.CLI.installer.yaml).
The public key and version-bound checksum signature follow
[upstream verification](https://github.com/yetone/magpie/blob/0e2949605325681fb2f820b735280ebf508e5da3/internal/update/signed.go).
The desktop image and previous versions are excluded from the CLI policy.

Use the first directory for the original CLI, `SHA256SUMS` and
`SHA256SUMS.sig` from that release, plus the unmodified
[license](https://github.com/yetone/magpie/blob/0e2949605325681fb2f820b735280ebf508e5da3/LICENSE)
and [notices](https://github.com/yetone/magpie/blob/0e2949605325681fb2f820b735280ebf508e5da3/THIRD_PARTY_NOTICES).
Use the second directory for an independently extracted app. Its
`magpie/` subdirectory must contain exactly `magpie.exe`, `LICENSE` and
`THIRD_PARTY_NOTICES`.

```text
vx node scripts/ci/verify-magpie-files.mjs --release-only <release-inputs>
vx node scripts/ci/verify-magpie-files.mjs <release-inputs> <extracted-application>
vx node --test --test-concurrency=1 tests/magpie-file-evidence.test.mjs
```

The first command checks the signed source and pinned digests only. It
returns `release-only` with `extractedFiles` set to `not-checked`. The
second command returns `file-match` when both sets of files agree.
The checker cannot establish where the second directory came
from. Separately retain the installer digest, extraction record, publisher
signature and build attestation before considering any release. A test using
synthetic inputs never proves that a real installer exists.
