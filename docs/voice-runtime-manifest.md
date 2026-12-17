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
- **Ordered sources.** Every artifact has an ordered `sources` list (upstream
  plus an optional mirror). All sources are verified against the same pinned
  SHA-256; a checksum mismatch from any source is treated as a failure and the
  next source is tried.
- **Reused verification and staging.** The Rust installer
  (`src-tauri/src/voice_runtime.rs`) reuses the SHA-256 verification and
  staged-write/atomic-swap approach of the sidecar updater (`sidecarkit`), so a
  failed install leaves the previously working runtime intact.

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
| `sha256` | string | Lowercase SHA-256 of the installed member (or of the raw file for models). |
| `archiveSha256` | string? | SHA-256 of the downloaded archive, checked before extraction. |
| `archiveMember` | string? | Member path to extract from the archive. |
| `size` | integer? | Expected artifact size in bytes (informational). |
| `sources` | string[] | Ordered HTTPS download URLs; first success wins. |

Model-specific fields include `file`, `language`, and `quantization`.

## Verification flow

1. For each source in order, download the raw bytes.
2. If `archiveSha256` is set, reject the download unless the raw bytes match it.
3. If `archiveMember` is set, extract that member from the archive.
4. Reject the result unless its SHA-256 matches `sha256`.
5. On success, stage the verified bytes to `<file>.staged`, re-verify the bytes
   on disk, back up the active file to `<file>.old`, and atomically rename the
   staged file into place. Any failure before the final rename leaves the
   previous active file untouched.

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
  archive hash and member verification, and preservation of the previous
  runtime when a staged file is corrupt.
- Node contract tests in `tests/voice-runtime-manifest.test.mjs` validate the
  manifest schema, pinned checksums, ordered HTTPS sources, the Windows
  AVX2/non-AVX2 variants, and the Rust/frontend IPC wiring.
