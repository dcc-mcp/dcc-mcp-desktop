// Pure predicates for the macOS Gatekeeper acceptance check. Kept separate so
// they can be unit tested on any host, while verify-macos-gatekeeper.mjs drives
// the actual codesign/stapler/spctl commands on macOS.
export function hasDeveloperIdAuthority(displayOutput) {
  return /Authority=Developer ID Application:/i.test(displayOutput);
}

export function bundleIdentifier(displayOutput) {
  return /Identifier=([^\s]+)/.exec(displayOutput)?.[1];
}

export function hasBundleIdentifier(infoPlistBuffer) {
  return infoPlistBuffer.includes(Buffer.from('CFBundleIdentifier'));
}

export function isTicketStapled(staplerOutput) {
  // Word boundaries avoid matching "invalid"; Tauri/Apple print one of these on success.
  return /\bvalid\b|already stapled|validate action worked|ticket found/i.test(staplerOutput);
}

export function isGatekeeperAccepted(assessmentOutput) {
  // spctl prints "<bundle>: accepted"; guard against "not accepted".
  return /(?<!not )\baccepted\b/i.test(assessmentOutput);
}
