# Desktop Apps settings fixture — proposed integration seam

This is an independent, read-only projection for Desktop #371. It is **not**
the CueMesh #297 wire schema, a registration implementation, or a second store.
The peer contract has not yet been frozen. No production route imports the
panel. All ready rows in the test are synthetic; no live app is reported.

## Integration order

1. Confirm the generic provider SDK and #297 capability negotiation,
   scoped request/response schemas, version/revision semantics, typed error
   codes, and exact auth/owner grant rules. A peer that is old, disconnected,
   unsupported, denied, or unknown must never expose an executable action.
2. Use a narrow typed client over the existing authenticated loopback transport
   in src/api/cuemeshClient.ts and src/api/tauriLoopbackFetch.ts (or the
   negotiated generic provider route). Do not make guesses about routes,
   request methods, field names, or permission enums before #297 lands.
   Decode once at the network boundary. Hold only a transient readback
   projection for the current node and project, not a durable local registry.
3. Keep provider advertisement, identity, availability and receipts in the
   existing provider/surface extension seams (#348 / #274). Do not register
   Compute operations as apps or assign permissions from presentation data.
   Studio remains a consumer of the same registry, not a separate inventory.
4. Extend the existing CodexSettingsWorkspace tab union, nav list, lazy
   import and selected-page branch after checking concurrent work. Use the
   existing icon and semantic tokens. Move fixture copy into the existing
   English/Chinese/Japanese locale workflow rather than ship English-only
   copy. The initial fixture adds no modal and cannot occlude WebView2; later
   native pickers and overlapping dialogs must satisfy useOverlayOcclusion.
5. Wire discovery, installation, authorization, connectivity, and verification
   independently from explicit readback; unknown observations stay unknown.
   "Discovered" in the fixture means a provider-confirmed discovery, which
   does not imply installability, access, or a verified callable capability.
   Existing StudioDiscoveryAndDeployCard has a legacy catalogue fallback that
   marks some unobserved adapters installed. Keep its legacy policy controls
   intact, but never copy that fallback into the Apps registry projection.
6. Implement scope-aware revisioned CRUD and owner approval only after
   the peer contract passes server-side tests. Keep unsaved form input on
   conflicts, redact native paths and credentials from Agent context,
   differentiate remove/revoke/stop/uninstall, and use only opaque references
   for cross-node access. Never let the UI resolve Rez packages, execute
   arbitrary shell commands, commit grants, or infer success from a click.

## Evidence gates

- The fixture's React tests exercise disconnected, unsupported, loading, error,
  denied evidence, five separately labeled evidence domains, filters, alias
  search, retry/readback callback, and state replacement on disconnect.
  Tests prohibit direct fetch and assert registration is disabled.
- Before integrating, add typed client contract fixtures for stale revisions,
  denials, reconnect, duplicate requests, redacted errors and scope changes.
  These must use the frozen #297 schema, not the view-only fixture's names.
- Real UI acceptance requires Settings entry, keyboard, both themes, reduced
  motion, WebView2 occlusion check, 380/1080/1440 layout matrix, validation and
  standard/deep chaos. Do not count the current isolated React fixture as
  these gates. Native register/authorize/resolve/launch/reuse/revoke tests,
  environment isolation, artifact handoff and StageCut are also pending.

## Metadata candidate alignment

The first JSON block in CueMesh docs/app-registry-contract.md at
7de9e701ea74dbf7daaf35d3d4307c0bae744f33 is copied to
fixtures/metadata-register-v1.json. appRegistryMetadataFixture.ts is a
fixture-only encoder for the portable metadata envelope. Its tests compare
the documented register payload, exercise complete replace and unregister
payloads, preserve the explicitly supplied idempotency key, refuse unsafe
JavaScript integer revisions, and project only the approved descriptor keys
(no authority, readiness, executable paths, protected environment or grants).
No code in the actual Settings workspace imports this module.

This revision is a candidate, not an enabled service. It has no HTTP routes,
durable repository, read/CRUD response schema, grant implementation or native
provider execution. The client must not guess an endpoint or map a declaration
to verified UI evidence. Before a real typed client can replace this fixture,
CueMesh must expose negotiated operations, scope-derived readback, atomic
idempotency and revision handling, distinct permission gates and live
capability receipts. Handle u64 revisions losslessly; JavaScript numbers above
MAX_SAFE_INTEGER must never be silently rounded. Keep writes disabled until
those service capabilities are verified.

## Compact application-library design

The disconnected fixture uses the existing Desktop semantic theme tokens and
Lucide glyphs. The library surfaces app identity, source, installation and
authorization separately in compact rows; the selected inspector preserves all
five explicit evidence domains. Desktop widths use an adjacent inspector, while
narrow widths keep the library visible until a row is explicitly opened and
display compact inline evidence. Closing the inline inspector restores focus to
its row and leaves every compact row collapsed. At the 780px container breakpoint, the single visible inspector switches between adjacent selection (aria-pressed) and inline expansion (aria-expanded); explicitly selected rows and keyboard focus are preserved across resize. Registration and execution remain disabled.

The search and filter counts are transient projections of the supplied rows.
"Discovered" means confirmed discovery, not installability. Optional app kind,
generic glyph and exact catalog mark are presentation-only. A mark is loaded
from the existing approved DCC catalog only when a presentation adapter supplies
its exact canonical ID. Unknown IDs and similarly named applications use
generic glyphs; no name-based inference, external image loading, or brand-based
authority is introduced. See the existing DCC asset notices.

The isolated browser preview is tested in dark and light, wide and narrow,
including keyboard row selection, independent evidence readback, close-and-
restore-focus, search and reset. These remain fixture tests; the live Settings,
native WebView2, actual registry service, and full workbench chaos gates are
still pending.
