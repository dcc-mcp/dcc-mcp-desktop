import type { InlineCode, Link, Parents, PhrasingContent, Root, Text } from 'mdast';
import type { LinkedDcc } from '../platform/linkedDcc';
import { fileDestination, mayaDestination, mayaObject, mayaScene, pathKey, type ReplyTarget } from './linkedReplyTargets';

export interface ReplyEvidence {
  panel: LinkedDcc;
  recordedRun: boolean;
  liveScene: string;
}

type Leaf = Text | InlineCode | Link;

// Never infer an owner or a target from quoted turns, examples, labels or hidden definitions.
function walk(parent: Parents, visit: (leaf: Leaf) => PhrasingContent[] | void) {
  if (parent.type === 'blockquote' || parent.type === 'delete' || parent.type === 'linkReference' ||
      parent.type === 'footnoteDefinition') return;
  const children = parent.children;
  for (let i = 0; i < children.length; i++) {
    const node = children[i];
    if (node.type === 'link' || node.type === 'inlineCode' || node.type === 'text') {
      const parts = visit(node);
      if (parts) {
        children.splice(i, 1, ...parts);
        i += parts.length - 1;
      }
    } else if ('children' in node) walk(node, visit);
  }
}

function sameOwner(text: string, { panel, recordedRun }: ReplyEvidence) {
  const ids: string[] = text.match(/\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/gi) ?? [];
  const pids = [...text.matchAll(/(?:\b(?:host[_ ]?)?pid\b|进程(?:号|ID))\s*[:：=#]?\s*(\d+)\b/gi)];
  // Old persisted prompts have an app source but no per-run target. Their visible
  // identity can only narrow an already authenticated frame, never choose one.
  return (recordedRun || (ids.length > 0 && pids.length > 0)) &&
    ids.every(id => id.toLowerCase() === panel.id) && pids.every(match => match[1] === String(panel.pid));
}

const boundary = /[\s，。；：、！？（）【】(),;=]/;
const bare = /(?:^|[\s，。；：、（【(=])((?:dcc:\/\/|file:\/\/\/|[a-z]:[\\/])[^\s，。；、！？）】]+)/gi;

function* references(text: string) {
  for (const match of text.matchAll(bare)) {
    let raw = match[1];
    const start = match.index + match[0].length - raw.length;
    if (text.slice(start - 2, start) === '](') continue;
    if (text[start - 1] === '(' && raw.endsWith(')')) raw = raw.slice(0, -1);
    if (/^[a-z]:/i.test(raw) && !/\.[a-z0-9]+$/i.test(raw)) {
      // A bare path with spaces must have an unambiguous end. Never link a folder prefix.
      const tail = text.slice(start, start + 1025).split(/[\n\r，。；、！？）】]/, 1)[0];
      if (!/\.[a-z0-9]+$/i.test(tail) || tail.slice(2).includes(':')) continue;
      raw = tail;
    }
    yield { raw, start };
  }
}

function sceneFor(paths: Map<string, string>, { panel, liveScene }: ReplyEvidence) {
  if (panel.app !== 'maya' || paths.size > 1) return;
  const reported = paths.values().next().value;
  if (mayaScene(liveScene)) {
    if (!reported || pathKey(liveScene) === pathKey(reported)) return liveScene;
  } else if (reported && (!liveScene || pathKey(reported).split('/').at(-1) === pathKey(liveScene))) {
    // Some inventories publish only a basename or no scene field. The host must
    // still verify this exact saved scene before it can select anything.
    return reported;
  }
}

function annotate(node: Link | InlineCode, target: ReplyTarget) {
  const data = node.data ??= {};
  data.hProperties = target.action === 'revealFile'
    ? { 'data-panel-path': target.path }
    : { 'data-panel-path': target.scene, 'data-panel-object': target.object };
}

export function replyTarget(properties?: Record<string, unknown>): ReplyTarget | undefined {
  const path = properties?.['data-panel-path'];
  const object = properties?.['data-panel-object'];
  if (typeof path !== 'string') return;
  if (object === undefined) return { action: 'revealFile', path };
  if (typeof object === 'string') return { action: 'selectObject', scene: path, object };
}

function linkText(text: string, filename: string | undefined, resolve: (raw: string) => ReplyTarget | undefined) {
  const parts: PhrasingContent[] = [];
  let cursor = 0;
  const add = (start: number, raw: string) => {
    if (start < cursor) return;
    const target = resolve(raw);
    if (!target) return;
    if (start > cursor) parts.push({ type: 'text', value: text.slice(cursor, start) });
    const label = target.action === 'selectObject' ? target.object : raw;
    const link: Link = { type: 'link', url: '', children: [{ type: 'text', value: label }] };
    annotate(link, target);
    parts.push(link);
    cursor = start + raw.length;
  };
  let scanned = 0;
  const names = (end: number) => {
    if (!filename) return;
    const lower = text.slice(scanned, end).toLowerCase();
    for (let i = lower.indexOf(filename); i >= 0; i = lower.indexOf(filename, i + filename.length)) {
      const start = scanned + i;
      if (boundary.test(text[start - 1] ?? ' ') && boundary.test(text[start + filename.length] ?? ' ')) {
        add(start, text.slice(start, start + filename.length));
      }
    }
  };
  for (const { raw, start } of references(text)) {
    names(start);
    add(start, raw);
    scanned = start + raw.length;
  }
  names(text.length);
  if (!cursor) return;
  if (cursor < text.length) parts.push({ type: 'text', value: text.slice(cursor) });
  return parts;
}

/** Resolve the whole settled reply before decorating any one mention. */
export function remarkLinkedReply(evidence: ReplyEvidence) {
  return (tree: Root, file: { value: string | Uint8Array }) => {
    const source = String(file.value);
    const visible: string[] = [];
    const scenes = new Map<string, string>();
    function collect(raw: string, link = false) {
      const path = fileDestination(raw, link) ?? mayaDestination(raw)?.scene;
      if (path && mayaScene(path)) scenes.set(pathKey(path), path);
    }
    // CommonMark can unescape punctuation or trim a code span. Do not upgrade
    // that rewritten spelling into an OS path or an exact Maya name.
    function original(node: Leaf) {
      const raw = source.slice(node.position?.start.offset, node.position?.end.offset);
      if (node.type === 'link') return raw.includes(node.url);
      if (node.type === 'inlineCode') return raw.replace(/^\x60+|\x60+$/g, '') === node.value;
      return raw === node.value;
    }
    walk(tree, node => {
      // A PID/UUID embedded in a file name or a URI is never historical evidence.
      if (node.type === 'text') {
        visible.push(node.value.replace(/[^\s，。；、！？）】]+/g, word => /[\\/]/.test(word) ? ' ' : word));
      } else if (node.type === 'inlineCode' && !/[\\/]/.test(node.value)) visible.push(node.value);
      if (!original(node)) return;
      if (node.type === 'link') collect(node.url, true);
      else if (node.type === 'inlineCode') collect(node.value);
      else for (const { raw } of references(node.value)) collect(raw);
    });
    if (!sameOwner(visible.join(' '), evidence)) return;
    const scene = sceneFor(scenes, evidence);
    const filename = scene && pathKey(scene).split('/').at(-1);
    function resolve(raw: string, kind: Leaf['type'] = 'text'): ReplyTarget | undefined {
      const file = fileDestination(raw, kind === 'link');
      if (file) return { action: 'revealFile', path: file };
      if (!scene) return;
      if (raw.toLowerCase() === filename) return { action: 'revealFile', path: scene };
      if (scenes.size !== 1) return;
      const object = mayaDestination(raw)?.object ??
        (kind === 'inlineCode' && mayaObject(raw) && !/^(?:maya|uuid|pid|host_pid|instance_id)$/i.test(raw) ? raw : undefined);
      if (object) return { action: 'selectObject', scene, object };
    }
    walk(tree, node => {
      if (!original(node)) return;
      if (node.type === 'text') return linkText(node.value, filename, resolve);
      const target = resolve(node.type === 'link' ? node.url : node.value, node.type);
      if (target) annotate(node, target);
    });
  };
}
