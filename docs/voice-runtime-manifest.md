# Local voice runtime manifest

`config/voice-runtimes.json` declares a reproducible, checksum-pinned local
speech runtime and multilingual models. It lets Desktop dictation install an
offline engine without vendoring upstream inference-engine source and without
depending on a single download host.

## Design

- **Upstream artifacts only.** The manifest pins released archives of
  `ggml-org/whisper.cpp` and published GGUF model files. No inference-engine
  source is vendored.
- **Per-platform, per-variant pinning.** Each target triple lists one or more
  variants. Windows x86_64 declares `avx2` and `no-avx2` variants; macOS arm64
  and x86_64 declare the universal Metal library variant, which is marked
  `installable: false` because it is linked at build time rather than installed
  at runtime.
- **Complete runtime file set.** Each installable variant declares a `files`
  array listing every member needed for a runnable inference CLI: the
  `whisper-cli` executable plus the shared libraries it loads at runtime.
  Windows includes `whisper.dll`, `ggml.dll`, `ggml-base.dll` and the bundled
  ggml CPU kernels; Linux includes `libwhisper.so.1`, `libggml.so.1`,
  `libggml-base.so.1` and the CPU kernels. Each member is independently
  SHA-256 pinned and sized.
- **Ordered sources.** Every artifact has an ordered `sources` list (upstream
  plus an optional mirror). All sources are verified against the same pinned
  checksums; a checksum mismatch from any source is treated as a failure and the
  next source is tried.
- **Reused verification and staging.** The Rust installer
  (`src-tauri/src/voice_runtime.rs`) reuses the SHA-256 verification and
  staged-write/atomic-swap approach of the sidecar updater (`sidecarkit`).
- **Non-blocking install.** The Tauri install command runs the download and
  disk work on a blocking thread so neither the main nor the WebView event loop
  is stalled. A process-wide mutex serializes installs that share a staging
  path.

## Schema

Top level:

| Field | Type | Meaning |
| --- | --- | --- |
| `schemaVersion` | integer | Manifest schema version (currently `1`). |
| `runtime` | object | Runtime identity: `id`, `version`, `upstream`, `license`, `kind`, `notes`. |
| `targets` | object | Map from target triple to a target entry. |
| `models` | array | Ordered list of installable models. |

Target entry:

| Field | Type | Meaning |
| --- | --- | --- |
| `os`, `arch` | string | Platform and architecture labels. |
| `supported` | boolean | Whether this target is supported; unsupported targets are explicitly marked. |
| `variants` | array | One or more runtime variants for the target. |

Variant (and model) artifact fields:

| Field | Type | Meaning |
| --- | --- | --- |
| `id` | string | Stable variant/model identifier. |
| `installable` | boolean | Whether the artifact can be installed at runtime (variants only). |
| `asset` | string | Upstream release asset file name. |
| `sha256` | string | Lowercase SHA-256 of the primary member (or of the raw file for models). |
| `archiveSha256` | string? | SHA-256 of the downloaded archive, checked before extraction. |
| `archiveMember` | string? | Primary member path to extract from the archive. |
| `archiveSize` | integer? | Expected archive size in bytes; bounds the download response. |
| `size` | integer? | Expected installed file-set size in bytes (informational). |
| `sources` | string[] | Ordered HTTPS download URLs; first success wins. |
| `files` | ArtifactFile[] | Complete installable member set (variants only). |

Each `ArtifactFile` carries `member` (path inside the archive), `name`
(installed basename), `sha256`, `size`, `primary` (exactly one is the executable)
and `executable` (whether to set the Unix execute bit).

Model-specific fields include `file`, `language`, and `quantization`.

## Verification flow

1. For each source in order, download the raw bytes, bounded by a size limit
   derived from `archiveSize` (or `size`) with slack, plus a hard cap.
2. If `archiveSha256` is set, reject the download unless the raw bytes match it.
3. Extract every member listed in `files`; reject a member whose size or
   SHA-256 does not match its pin.
4. Stage the complete file set in a sibling `.staging` directory, re-verify the
   bytes on disk, and set the Unix execute bit only on members flagged
   `executable` (the CLI, not the shared libraries or models).
5. Back up the active directory to `.old`, then atomically rename staging into
   place. Any failure before the final rename leaves the previous active
   version intact, and a crash that leaves no active version is recovered from
   `.old` on the next install.
6. Concurrent installs are serialized, so two callers never race on a staging
   path.

## Partial-success semantics

The runtime is installed first and atomically. If the optional model step is
requested and fails, the command still succeeds: it returns a structured report
whose `model.status` is `failed` with the error, while `runtime_path` identifies
the installed runtime. This keeps the previously working runtime available and
makes an offline retry explicit. The frontend client exposes the same
`InstallVoiceRuntimeReport` / `VoiceModelInstallResult` types.

## Target coverage

| Target | Status | Variants |
| --- | --- | --- |
| `x86_64-pc-windows-msvc` | supported | `avx2`, `no-avx2` |
| `x86_64-unknown-linux-gnu` | supported | `default` |
| `aarch64-apple-darwin` | supported | `metal-universal` (library, not runtime-installed) |
| `x86_64-apple-darwin` | supported | `metal-universal` (library, not runtime-installed) |

Other targets (for example `aarch64-pc-windows-msvc`) are intentionally not
declared and therefore report as unsupported.

## Tests

- Rust unit tests in `voice_runtime.rs` cover source fallback (first source
  fails, second succeeds), checksum-mismatch rejection from every source,
  archive hash and every-member verification, complete file-set swap,
  rejection of a corrupt staged file, recovery of a previous version when the
  active directory is missing, Unix execute-bit handling, and download body
  limits.
- Node contract tests in `tests/voice-runtime-manifest.test.mjs` validate the
  manifest schema, pinned checksums, ordered HTTPS sources, the Windows
  AVX2/non-AVX2 variants, the complete Windows/Linux runtime file sets, the
  async/off-thread install command, and the Rust/frontend IPC wiring.
