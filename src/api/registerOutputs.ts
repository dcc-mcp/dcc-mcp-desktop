import { cuemeshClient } from './cuemeshClient';
import { requestJson, type OutputAssetKind } from './cuemeshNextClient';
import { desktopLibrary, desktopManaged } from './desktopManagement';
import { hasLibraryCredential, libraryAccount, notifyLibraryChanged } from './libraryIndex';
import { isLoopbackHostname, resolveCueMeshOrigin } from '../platform/platformAdapter';
import type { Registration } from '../stores/libraryRegistration';
import type { WorkbenchThread } from '../types/workbench';
import { generatedOutputs } from '../windows/main/library/generated';
import { normalized } from '../windows/main/library/locations';

interface Claim { path: string; kind: OutputAssetKind }
interface Receipt { session_id: string; run_id: string; registered: number; skipped: number }

/** Only structured publications from this completed turn may become durable metadata.
 * A chat reference, pasted link, read, or draft attachment is not a new deliverable. */
export function publicationClaims(thread: WorkbenchThread, studio: string, origin: string, revision: number) {
  const unique = new Map<string, Claim>();
  const project = (thread.worktreePath || thread.projectDir || '').replace(/\\/g, '/').replace(/\/+$/, '');
  const filtered = thread.turns.map(turn => ({
    ...turn,
    // Keep structured file cards, never promote ordinary Markdown links into durable records.
    replyMarkdown: (turn.replyMarkdown?.match(/^```(?:a2ui|ag-ui|agui|ui-choices|json)?[ \t]*\r?\n[\s\S]*?^```[ \t]*$/gim) ?? []).join('\n'),
  }));
  for (const { location, kind } of generatedOutputs({ ...thread, turns: filtered }, studio, origin, revision)) {
    let path: string;
    if (location.type === 'file' && project && normalized(location.value).startsWith(normalized(project) + '/')) {
      path = location.value.slice(project.length + 1);
    } else if (location.type === 'media') {
      path = decodeURIComponent(location.value);
    } else if (location.type === 'artifact') {
      path = 'artifact://' + location.value;
    } else continue;
    if (!path || path.length > 512 || /[?#%\\]|(?:^|[\/_.-])(?:credentials?|password|secret|token|api[_-]?key)(?:[_.-]|$)/i.test(path)) continue;
    const key = location.type === 'file' ? normalized(location.value) : path;
    if (!unique.has(key)) unique.set(key, { path, kind });
  }
  return [...unique.values()];
}

export async function registerOutputs(
  thread: WorkbenchThread, runId: string, selection: Registration, current: () => boolean,
) {
  const { scope, choice } = selection;
  const origin = cuemeshClient.getBaseUrl();
  const managed = desktopManaged();
  const sessionId = thread.cuemeshSessionId;
  const active = () => current() && scope.connection === cuemeshClient.getConnectionRevision() &&
    origin === cuemeshClient.getBaseUrl() && origin === resolveCueMeshOrigin() && managed === desktopManaged();
  if (!active() || !sessionId) return;
  const endpoint = new URL(origin);
  if (!hasLibraryCredential() || origin !== endpoint.origin || (endpoint.protocol !== 'https:' &&
      (endpoint.protocol !== 'http:' || !isLoopbackHostname(endpoint.hostname)))) throw new Error('Not connected');
  const claims = publicationClaims(thread, cuemeshClient.getStudioBridgeUrl(), origin, scope.connection);
  if (!claims.length || !active()) return;
  if (choice.account !== await libraryAccount(active)) throw new Error('Owner changed');
  const identity = { session_id: sessionId, agent_id: thread.agentId, run_id: runId,
    ...(scope.project && { project: scope.project }) };
  let incomplete = false;
  for (let offset = 0; offset < claims.length;) {
    if (!active()) return;
    const outputs = claims.slice(offset, offset + 64);
    const encode = () => JSON.stringify({ ...identity, outputs });
    while (outputs.length && new TextEncoder().encode(encode()).byteLength > 65536) outputs.pop();
    if (!outputs.length) throw new Error('Output too large');
    const init = { method: 'POST', signal: AbortSignal.timeout(10000), body: encode() };
    const receipt = managed
      ? await desktopLibrary<Receipt>('/api/v1/library/items', init)
      : await requestJson<Receipt>('/api/v1/library/items', {
        ...init, redirect: 'error', cache: 'no-store', credentials: 'omit', headers: cuemeshClient.getAuthHeaders(),
      });
    init.signal.throwIfAborted();
    if (!active()) return;
    if (receipt?.session_id !== sessionId || receipt.run_id !== runId ||
        !Number.isSafeInteger(receipt.registered) || receipt.registered < 0 ||
        !Number.isSafeInteger(receipt.skipped) || receipt.skipped < 0 ||
        receipt.registered + receipt.skipped !== outputs.length) throw new Error('Missing registration receipt');
    if (receipt.registered) notifyLibraryChanged(scope.connection, sessionId);
    incomplete ||= receipt.skipped > 0;
    offset += outputs.length;
  }
  if (incomplete) throw new Error('Some outputs were not registered');
}
