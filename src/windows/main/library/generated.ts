import type { Nodes } from 'mdast';
import remarkParse from 'remark-parse';
import { unified } from 'unified';
import { markOpenBlocks, safeWidget } from '../../../components/chat/TranscriptBlocks';
import { isProactiveTurn } from '../../../lib/autonomy';
import { attachmentName, publishedRaster } from '../../../lib/chatAttachments';
import type { ChatTurn, WorkbenchThread } from '../../../types/workbench';
import { materialProject } from '../materialSearch';
import { locateOutput, outputKind, outputName, publicTitle, type LibraryLocation } from './locations';

type Publication = { path: string; name?: string; sizeBytes?: number; picture?: boolean };
const parser = unified().use(remarkParse);
const markIncomplete = markOpenBlocks();
const parsed = new WeakMap<ChatTurn, { text: string; files: Publication[] }>();
const rawLink = /(?:^|[\s(（<，。；：、])((?:https?:\/\/|file:\/\/\/|\/(?:artifacts|a|api\/v1\/artifacts)\/|\/api\/(?:media|image-preview|v1\/files\/stream)\?)[^\s"'<>）)\x60\]，。；！？、]+)/gi;

function fileCards(code: string): Publication[] {
  if (code.length > 65536) return [];
  try {
    const spec = JSON.parse(code);
    if (typeof spec?.type !== 'string') return [];
    const kind = spec.type.replace(/^(?:a2ui|ag-ui|agui)[.:/_-]/i, '');
    if (kind === 'file-card' && typeof spec.path === 'string') {
      return [{ path: spec.path, name: typeof spec.name === 'string' ? attachmentName(spec.name) : undefined,
        sizeBytes: Number.isSafeInteger(spec.sizeBytes) && spec.sizeBytes >= 0 ? spec.sizeBytes : undefined }];
    }
    if (kind === 'changed-files' && safeWidget(spec, kind)) {
      return spec.files.map(({ path }: Publication) => ({ path }));
    }
  } catch {
    // Malformed cards stay inert, just as in the transcript.
  }
  return [];
}

/** Read the public reply structure only. Never mine tool fences, prompts, reasoning or user attachments. */
function replyFiles(turn: ChatTurn) {
  const text = turn.replyMarkdown;
  if (!text || !/(?:\]\(|[\\/]|file-card|changed-files|\]\[)/.test(text)) return [];
  const cached = parsed.get(turn);
  if (cached?.text === text) return cached.files;
  const files: Publication[] = [];
  const definitions = new Map<string, string>();
  const linked = new Set<string>();
  const visit = (node: Nodes) => {
    switch (node.type) {
      case 'image':
      case 'link':
        files.push({ path: node.url });
        return;
      case 'imageReference':
      case 'linkReference':
        linked.add(node.identifier);
        return;
      case 'definition':
        if (!definitions.has(node.identifier)) definitions.set(node.identifier, node.url);
        return;
      case 'code':
        if (!node.data?.hProperties?.['data-incomplete'] && /^(?:a2ui|ag-ui|agui|ui-choices|json|)$/i.test(node.lang ?? '')) {
          files.push(...fileCards(node.value));
        }
        return;
      case 'inlineCode':
        if (/^(?:[a-z]:[\\/]|\/|file:\/\/\/|https?:\/\/)/i.test(node.value)) files.push({ path: node.value });
        return;
      case 'text':
        for (const match of node.value.matchAll(rawLink)) files.push({ path: match[1].replace(/[.,;:!]+$/, '') });
        return;
      case 'blockquote':
        return;
    }
    if ('children' in node) node.children.forEach(visit);
  };
  const tree = parser.parse(text);
  markIncomplete(tree, { value: text });
  visit(tree);
  for (const id of linked) {
    const path = definitions.get(id);
    if (path) files.push({ path });
  }
  parsed.set(turn, { text, files });
  return files;
}

export function ownedTurn(thread: WorkbenchThread, turn: ChatTurn, revision?: number) {
  const owner = turn.inputOwner;
  const session = turn.replySource?.event?.session_id;
  return turn.kind !== 'fresh-start' && !isProactiveTurn(turn) && turn.agentId === thread.agentId &&
    (!session || session === thread.cuemeshSessionId) &&
    (!owner || (owner.agentId === thread.agentId && owner.sessionId === thread.cuemeshSessionId &&
      (revision == null || owner.connection === revision)));
}

const writeTool = /(?:^|[._-])(?:write|edit|patch|replace|create|save|export|render|generate)(?:_?file|_?image|_?document)?(?:$|[._-])/i;

export function* generatedOutputs(
  thread: WorkbenchThread, studio: string, origin: string, revision?: number,
) {
  const project = materialProject(thread) || null;
  for (const [index, turn] of thread.turns.entries()) {
    if (!ownedTurn(thread, turn, revision)) continue;
    const files: Publication[] = [];
    const pictures = new Map<string, { id?: string; name?: string }>();
    const image = (src?: string, id?: string, name?: string) => {
      if (typeof src !== 'string' || !src) return;
      if (!src.startsWith('data:')) {
        files.push({ path: src, picture: true });
        return;
      }
      if (!pictures.has(src) && publishedRaster(src)) pictures.set(src, { id, name });
    };
    for (const picture of turn.replyPictures ?? []) image(picture.src, picture.id, picture.alt);
    for (const step of turn.steps ?? []) {
      if (step.status !== 'done' || step.cancelled || step.command?.exitCode) continue;
      if (step.generatedImage?.status === 'done') image(step.generatedImage.imageUrl);
      if (step.file && writeTool.test(step.toolName ?? '')) files.push({ path: step.file.path });
    }
    const message = turn.replySource?.assistantMessageId || turn.runId || turn.id;
    const base = { turn, index, message };
    let slot = 0;
    for (const [src, { id, name }] of pictures) {
      const ext = src.slice(11, src.indexOf(';'));
      const title = publicTitle(name && attachmentName(name), 'image.' + ext);
      const identity = JSON.stringify([thread.cuemeshSessionId, message, id || null, id ? null : slot++]);
      const location: LibraryLocation = { type: 'picture', value: identity, read: () => src };
      yield { ...base, location, kind: 'image' as const, title, sizeBytes: undefined };
    }
    if (!turn.streaming) files.push(...replyFiles(turn));
    for (const file of files) {
      const location = locateOutput(file.path, project, studio, origin, true);
      if (!location) continue;
      const kind = outputKind(location);
      if (!kind || (file.picture && kind !== 'image')) continue;
      const title = publicTitle(file.name, outputName(location));
      yield { ...base, location, kind, title, sizeBytes: file.sizeBytes };
    }
  }
}
