# DCC Buddy private display protocol v1

DCC Buddy reads an existing DCC-CUA virtual display through three local Tauri commands. The adapter never captures a window, opens a network listener, starts a host, injects input, changes focus or applies an action itself. Only the publisher can change the owner and report an acknowledgement.

## Desktop boundary

Both the invoking webview and its parent window must have the label `main`. Bundled pages use the internal Tauri origin. Development builds also allow the configured loopback development origin. The webview and the raw invoke request are injected by Tauri. The table lists the complete JavaScript arguments.

| Command | Arguments | Success |
| --- | --- | --- |
| `private_display_list` | `{ scope }` | Array of live DisplayInfo objects, possibly empty |
| `private_display_frame` | `{ scope, instance, after }` | DisplayFrame with an inline JPEG or null |
| `private_display_control` | `{ scope, instance, epoch, action }` | Fresh 32-character lowercase hexadecimal request ID |

Scope is an object with exactly three nonblank strings named account, workspace and session. All three must match the grant verbatim, including case and whitespace. The native adapter rejects surplus arguments, including paths, URLs, coordinates and input events. Use unsigned integers for after and epoch. Use the last accepted sequence for the same launch as after. Publishers should start at sequence 1 so a first read with after 0 returns the image.

An absent grant source or a failed grant check produces an empty list. An unavailable frame or rejected control rejects the invoke with the same opaque error `unavailable`. Discard the previous picture and pending UI state when a channel disappears, a read fails or scope changes. A returned request ID only confirms publication. Wait for a signed acknowledgement and the resulting state before reporting success.

## Local authority

The trusted launcher sets `DCC_BUDDY_PRIVATE_DISPLAY_GRANTS` in the desktop process before launch. Its value must be an absolute local path ending in the literal file name `grants.json`. Keep the directory on a local volume under permissions restricted to the launcher, publisher and authorized desktop process. A writer with access to this file can grant access or replace a key. HMAC authenticates channel files relative to this trust root. It does not encrypt the files or authenticate the grant issuer.

The webview never supplies a file name, path or signing key. The protocol uses three fixed file names under the grant directory.

~~~text
grants.json
<instance>/display.json
<instance>/control.json
~~~

The adapter also briefly stages an outgoing request in the instance directory. It never creates the directory or edits the grant or display files. Paths containing traversal, UNC or device prefixes, symbolic links, Windows reparse points and hard-linked input files are rejected. On Windows, mapped network drives are excluded and a handle to each ancestor is retained while accessing the channel. Each input file is limited to 1,048,576 bytes, including the JSON envelope.

Use UTF-8 JSON without a BOM. Replace grants.json and display.json atomically from the same directory. The grant document contains version 1 and an array named grants with at most 16 entries. Each entry has the following fields.

| Field | Meaning |
| --- | --- |
| scope | Exact account, workspace and session object |
| instance | 32 lowercase hexadecimal characters, unique in the file |
| secret | Fresh 32 random bytes per launch encoded as 64 lowercase hexadecimal characters |
| expiresMs | Absolute Unix milliseconds, strictly in the future, at most 3,600,000 ms ahead |
| application | ASCII application name, for example Blender |
| runtime | Three numeric components, for example 1.33.0 |
| pid, hwnd | Nonzero unsigned PID and native window handle |
| display | Local display number such as :0 or :0.0 |
| controls | Boolean grant of permission to request control |

Issue a fresh key and instance when changing the target or scope. Do not share a signing key between channels. The main webview supplies the scope selector. The launcher must restrict grants to the identities the process may access. Every operation reads the current grants and checks them again before returning data or publishing a request. Remove the grant to revoke access. A malformed channel is skipped independently. A malformed document, unknown version or excessive number of entries disables the whole source. Duplicate assignments of an instance are ineligible.

## Signed display and control files

Both files use the same envelope. The payload is a JSON **string** containing the original inner JSON text. The MAC is lowercase hexadecimal. Compute it over the exact UTF-8 bytes of that text, including whitespace, before escaping it for the outer JSON. Verify before decoding the inner object. Do not parse and reserialize the inner text to verify the signature.

~~~text
mac = hex_lower(HMAC_SHA256(hex_decode(secret), utf8(payload)))
envelope = { "payload": payload, "mac": mac }
~~~

The signed display payload contains exactly these fields.

| Fields | Validation |
| --- | --- |
| version, provider | 1 and dcc-cua |
| runtime, application, instance, pid, hwnd, display | Exact grant identity |
| seq, epoch | Unsigned 64-bit frame sequence and ownership epoch |
| owner | agent, paused, human or closed |
| recording | Boolean |
| sentMs | Unix milliseconds, at most 3,500 ms old and at most 1,000 ms ahead |
| width, height | Positive integers up to 1600 by 1200, matching the JPEG header |
| stage | Short ASCII identifier starting with a letter, up to 64 letters, digits, underscores or hyphens |
| progress | Integer from 0 through 100 |
| ack | Null or an acknowledgement string, normally the last consumed request ID. Keep paths, keys and control characters out of this field |
| jpeg | Standard base64 JPEG including the image end marker, without a data URI prefix |

Increment seq whenever any payload byte changes. Do not decrease epoch or sentMs. The adapter remembers the highest accepted sequence, epoch, timestamp and a digest of the original scope and target for each observed launch until grant expiry. It rejects changes to that binding under the same instance and key. A repeated sequence must carry the identical authenticated payload. A valid closed frame is terminal for that launch. There is no persistent replay database or cached picture. A desktop restart relies on a fresh launch key, current grant and frame freshness.

DisplayInfo omits jpeg and adds the grant's controls boolean. DisplayFrame is the same flat object plus jpeg. Its value is null exactly when after equals the verified sequence. The publisher must not supply controls inside the signed frame. When jpeg is null, reuse only the previous image and apply the new controls value. A permission change can occur without a change of sequence.

For interoperability with the desktop TypeScript client, use positive JavaScript-safe integers for seq and epoch and at most 1,000,000 characters for the base64 JPEG. The entire envelope must still fit the native file limit.

## Control handoff

Every request requires controls and recording to be true, an exact epoch match and a current, authenticated live frame.

| Action | Required owner | Intended result |
| --- | --- | --- |
| pause | agent | paused |
| take | paused | human |
| resume | paused or human | agent |
| front, side, perspective | human with stage verified | Requested view only |

The signed control payload contains exactly version (1), instance, id, epoch, action and sentMs. The adapter flushes a same-directory temporary file, rechecks the frame and grant, then publishes control.json atomically without replacing an existing entry. There is no implicit timeout-based overwrite, even for malformed files or a stale pending request.

The receiver owns consumption and cleanup. Recheck the current grant, signature, target, request freshness, epoch, recording and allowed transition at execution time. Consume a valid ID at most once and reject stale or duplicate IDs. Publish a newer signed frame with the resulting owner, epoch and ack. Remove the consumed request safely so the next request can be published. The receiver must invalidate pending work when authority ends, including revocation between the last desktop check and execution.

## Headless validation

The Rust tests use temporary directories, synthetic JPEGs and local fixtures. They do not require a webview, DCC process, desktop capture, real grant or network access. The following command selects these tests after the module is registered in the desktop binary.

~~~sh
vx cargo test --offline --manifest-path src-tauri/Cargo.toml --bin dcc-mcp-desktop private_display
~~~