# macOS Gatekeeper verification

Official Desktop releases are built with a **Developer ID Application** signature, a hardened runtime, and are notarized and stapled by the release pipeline. That lets the `.dmg` open under the default Gatekeeper policy (`spctl --status` reports `assessments enabled`) without a "damaged and can't be opened" warning.

## Verify a downloaded release

After mounting the downloaded DMG and copying `DCC Buddy.app` to `/Applications`, you can confirm the signature and notarization from a terminal:

```sh
# Deep signature validation: expect "code object is valid at all levels" or exit 0.
codesign --verify --deep --strict --verbose=2 /Applications/DCC\ Buddy.app

# Show the signer: expect "Authority=Developer ID Application: ...".
codesign --display --verbose=4 /Applications/DCC\ Buddy.app

# Confirm the notarization ticket is stapled: expect "validate action worked" / "valid".
xcrun stapler validate /Applications/DCC\ Buddy.app

# Run the same Gatekeeper assessment the OS performs: expect "accepted".
spctl -a -vvv -t install /Applications/DCC\ Buddy.app
```

If any of these fail, first re-download the installer from the official release page and compare its SHA-256 against the published `SHA256SUMS-aarch64-apple-darwin.txt` (or the Intel equivalent). A truncated or re-encoded download is a different failure than a signing problem.

## Known issue: older ad-hoc signed builds

The v0.1.8 and earlier DMGs carried only the linker's ad-hoc signature: no Developer ID, no bundle-level `CodeResources`, and no notarization ticket. macOS 15+ no longer offers an "Open Anyway" escape hatch for an invalid signature, so those builds show "DCC Buddy is damaged and can't be opened" when Gatekeeper is enabled. The checksum and disk image were intact on those releases; the bundle signature was the problem.

For those **older** builds only, if you choose to proceed despite the invalid signature, the command-line route is:

```sh
# Remove the download quarantine attribute, then launch directly.
xattr -dr com.apple.quarantine /Applications/DCC\ Buddy.app
open /Applications/DCC\ Buddy.app
```

This bypass is a workaround for legacy artifacts, **not** the expected state of an official release. Prefer upgrading to a signed and notarized build. If a current, checksum-verified official DMG still fails the checks above, report it with the exact `codesign`, `stapler`, and `spctl` output rather than relying on the bypass.

## How the release pipeline enforces this

The release workflow imports `APPLE_CERTIFICATE` into an ephemeral keychain, passes `APPLE_SIGNING_IDENTITY`, `APPLE_ID`, `APPLE_PASSWORD`, and `APPLE_TEAM_ID` to Tauri (which signs, notarizes, and staples the bundles), and then runs `vx just verify-macos-gatekeeper` on every macOS build where a Developer ID identity is configured. The check fails the build if the signature is ad-hoc, the identifier is wrong, the bundle is not deep-strict valid, the ticket is not stapled, or Gatekeeper rejects the app. `src-tauri/entitlements.plist` grants only the hardened-runtime exceptions the embedded WebView requires (JIT and unsigned executable memory).
